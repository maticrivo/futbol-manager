'use server'

import { and, eq } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { getDb, type Db } from '@/db'
import { entries } from '@/db/schema'
import { clearDecline, decline, removeGuest, signup, updateDeclineReason, updateWithdrawReason, withdraw } from '@/domain/entries'
import { advanceMatch } from '@/domain/lock'
import { notifyLiveOffers } from '@/domain/notifications'
import { claimOffer, joinQueue, leaveQueue } from '@/domain/queue'
import { toActionResult, type ActionResult } from '@/lib/actions'
import { requireMember } from '@/lib/auth'
import { defaultTransport } from '@/lib/push'
import type { Result } from '@/lib/result'

type MatchInput = { db: Db; member: Awaited<ReturnType<typeof requireMember>>; matchId: number; now: Date }
type Mutation = (input: MatchInput) => Promise<Result<unknown>>
type EntryMutation = (input: MatchInput & { entryId: number }) => Promise<Result<unknown>>

function positiveId(value: FormDataEntryValue | null): number | null {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

async function run(
  formData: FormData,
  action: { match: Mutation } | { entry: EntryMutation },
  notifyOffers = false,
): Promise<ActionResult> {
  const member = await requireMember()
  const matchId = positiveId(formData.get('matchId'))
  if (matchId === null) return { ok: false, code: 'NOT_FOUND' }

  const db = getDb()
  let mutate: Mutation
  if ('entry' in action) {
    const entryId = positiveId(formData.get('entryId'))
    if (entryId === null) return { ok: false, code: 'NOT_FOUND' }
    // Entry services derive their match from the entry ID. Verify the posted pair
    // so we advance the same match the service is about to mutate.
    const [entry] = await db.select({ id: entries.id }).from(entries)
      .where(and(eq(entries.id, entryId), eq(entries.matchId, matchId)))
    if (!entry) return { ok: false, code: 'NOT_FOUND' }
    mutate = input => action.entry({ ...input, entryId })
  } else {
    mutate = action.match
  }

  const now = new Date()
  await advanceMatch(db, matchId, now)
  const result = await mutate({ db, member, matchId, now })
  if (result.ok && notifyOffers) {
    try {
      await notifyLiveOffers(db, matchId, now, defaultTransport)
    } catch (error) {
      console.error('offer push failed', error)
    }
  }
  const actionResult = toActionResult(result)
  // Advancement can change the screen even when the requested mutation fails.
  revalidatePath('/')
  return actionResult
}

export async function signupAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { match: ({ db, member, matchId, now }) => signup(db, { memberId: member.id, matchId, now }) })
}

export async function withdrawAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { entry: ({ db, member, entryId, now }) => withdraw(db, { actorMemberId: member.id, entryId, now }) }, true)
}

export async function declineAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { match: ({ db, member, matchId, now }) => decline(db, { memberId: member.id, matchId, now }) }, true)
}

// Both reason actions run from the post-action dialog; "skip" sends no reason and just clears the prompt.
function reasonFrom(formData: FormData): string | null {
  return formData.get('skip') === null ? (formData.get('withdrawReason') as string | null) || null : null
}

export async function updateWithdrawReasonAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const member = await requireMember()
  const entryId = positiveId(formData.get('entryId'))
  if (entryId === null) return { ok: false, code: 'NOT_FOUND' }

  const result = await updateWithdrawReason(getDb(), {
    entryId, actorMemberId: member.id, now: new Date(), reason: reasonFrom(formData),
  })
  revalidatePath('/')
  return toActionResult(result)
}

export async function updateDeclineReasonAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const member = await requireMember()
  const matchId = positiveId(formData.get('matchId'))
  if (matchId === null) return { ok: false, code: 'NOT_FOUND' }

  const result = await updateDeclineReason(getDb(), {
    memberId: member.id, matchId, now: new Date(), reason: reasonFrom(formData),
  })
  revalidatePath('/')
  return toActionResult(result)
}

export async function clearDeclineAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { match: ({ db, member, matchId, now }) => clearDecline(db, { memberId: member.id, matchId, now }) })
}

export async function joinQueueAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { match: ({ db, member, matchId, now }) => joinQueue(db, { memberId: member.id, matchId, now }) })
}

export async function leaveQueueAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { match: ({ db, member, matchId, now }) => leaveQueue(db, { memberId: member.id, matchId, now }) })
}

export async function claimOfferAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, { entry: ({ db, member, entryId, now }) => claimOffer(db, { memberId: member.id, entryId, now }) })
}

export async function removeGuestAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return run(formData, {
    entry: ({ db, member, entryId, now }) => removeGuest(db, {
      actorMemberId: member.id, entryId, now, asAdmin: member.role === 'admin',
    }),
  }, true)
}
