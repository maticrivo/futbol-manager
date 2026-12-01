'use server'

import { and, eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { getDb, type Db } from '@/db'
import { guestCandidates } from '@/db/schema'
import {
  approveGuestCandidate, proposeGuestCandidate, rejectGuestCandidate, withdrawGuestCandidate,
} from '@/domain/guestCandidates'
import { advanceMatch } from '@/domain/lock'
import { notifyGuestCandidateDecision } from '@/domain/notifications'
import { toActionResult, type ActionResult } from '@/lib/actions'
import { requireAdmin, requireMember } from '@/lib/auth'
import { defaultTransport } from '@/lib/push'

function positiveId(value: FormDataEntryValue | null): number | null {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

function stringField(formData: FormData, name: string): string {
  const value = formData.get(name)
  return typeof value === 'string' ? value : ''
}

function revalidateMatch(matchId: number) {
  revalidatePath('/')
  revalidatePath('/admin')
  revalidatePath(`/admin/matches/${matchId}`)
}

/** Verifies the posted candidate belongs to the posted match before any advancement. */
async function candidateExists(db: Db, matchId: number, candidateId: number): Promise<boolean> {
  const [candidate] = await db.select({ id: guestCandidates.id }).from(guestCandidates)
    .where(and(eq(guestCandidates.id, candidateId), eq(guestCandidates.matchId, matchId)))
  return candidate !== undefined
}

export async function proposeGuestCandidateAction(
  _prev: ActionResult | null, formData: FormData,
): Promise<ActionResult> {
  const member = await requireMember()
  const matchId = positiveId(formData.get('matchId'))
  if (matchId === null) return { ok: false, code: 'NOT_FOUND' }

  const db = getDb()
  const now = new Date()
  await advanceMatch(db, matchId, now)
  const result = await proposeGuestCandidate(db, {
    proposerMemberId: member.id,
    matchId,
    name: stringField(formData, 'guestName'),
    now,
  })
  if (!result.ok) return toActionResult(result)

  revalidatePath('/')
  return { ok: true }
}

export async function withdrawGuestCandidateAction(
  _prev: ActionResult | null, formData: FormData,
): Promise<ActionResult> {
  const member = await requireMember()
  const matchId = positiveId(formData.get('matchId'))
  const candidateId = positiveId(formData.get('candidateId'))
  if (matchId === null || candidateId === null) return { ok: false, code: 'NOT_FOUND' }
  const db = getDb()
  if (!await candidateExists(db, matchId, candidateId)) return { ok: false, code: 'NOT_FOUND' }

  const now = new Date()
  await advanceMatch(db, matchId, now)
  const result = await withdrawGuestCandidate(db, {
    candidateId,
    actorMemberId: member.id,
    now,
  })
  if (!result.ok) return toActionResult(result)

  revalidatePath('/')
  return { ok: true }
}

export async function approveGuestCandidateAction(
  _prev: ActionResult | null, formData: FormData,
): Promise<ActionResult> {
  const admin = await requireAdmin()
  const matchId = positiveId(formData.get('matchId'))
  const candidateId = positiveId(formData.get('candidateId'))
  if (matchId === null || candidateId === null) return { ok: false, code: 'NOT_FOUND' }
  const db = getDb()
  if (!await candidateExists(db, matchId, candidateId)) return { ok: false, code: 'NOT_FOUND' }

  const now = new Date()
  await advanceMatch(db, matchId, now)
  const result = await approveGuestCandidate(db, {
    candidateId,
    actorId: admin.id,
    now,
    reason: stringField(formData, 'reason'),
  })
  if (!result.ok) return toActionResult(result)

  // Best-effort: the decision is committed, so a push failure must not fail the action.
  try {
    await notifyGuestCandidateDecision(db, {
      candidate: result.value.candidate,
      entryStatus: result.value.entry.status,
      transport: defaultTransport,
      now,
    })
  } catch (error) {
    console.error('guest candidate push failed', error)
  }

  revalidateMatch(matchId)
  return { ok: true }
}

export async function rejectGuestCandidateAction(
  _prev: ActionResult | null, formData: FormData,
): Promise<ActionResult> {
  const admin = await requireAdmin()
  const matchId = positiveId(formData.get('matchId'))
  const candidateId = positiveId(formData.get('candidateId'))
  if (matchId === null || candidateId === null) return { ok: false, code: 'NOT_FOUND' }
  const db = getDb()
  if (!await candidateExists(db, matchId, candidateId)) return { ok: false, code: 'NOT_FOUND' }

  const now = new Date()
  await advanceMatch(db, matchId, now)
  const result = await rejectGuestCandidate(db, { candidateId, actorId: admin.id, now })
  if (!result.ok) return toActionResult(result)

  // Best-effort: the decision is committed, so a push failure must not fail the action.
  try {
    await notifyGuestCandidateDecision(db, {
      candidate: result.value,
      entryStatus: null,
      transport: defaultTransport,
      now,
    })
  } catch (error) {
    console.error('guest candidate push failed', error)
  }

  revalidateMatch(matchId)
  return { ok: true }
}
