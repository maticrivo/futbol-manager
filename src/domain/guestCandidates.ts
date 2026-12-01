import { and, asc, eq, getTableColumns } from 'drizzle-orm'
import type { Db, Tx } from '@/db'
import { entries, guestCandidates, matches, users } from '@/db/schema'
import { err, ok, type Result } from '@/lib/result'
import { writeAudit } from './audit'
import { isValidReason, lockAdminActor } from './charges'
import { isLocked, lockMatch, remainingSpots, type Entry } from './entries'
import type { Match } from './matches'

export type GuestCandidate = typeof guestCandidates.$inferSelect
export type GuestCandidateView = GuestCandidate & {
  proposerName: string | null
  entryStatus: Entry['status'] | null
}

const MAX_NAME_LENGTH = 120

async function lockMatchForCandidate(tx: Tx, candidateId: number): Promise<Match | undefined> {
  // Mirror lockMatchForEntry: the scalar lookup only locates the parent, so
  // FOR UPDATE locks the match rather than the subquery's candidate row.
  const matchId = tx.select({ matchId: guestCandidates.matchId }).from(guestCandidates)
    .where(eq(guestCandidates.id, candidateId))
  const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update')
  return match
}

async function readCandidate(tx: Tx, candidateId: number): Promise<GuestCandidate> {
  const [candidate] = await tx.select().from(guestCandidates).where(eq(guestCandidates.id, candidateId))
  if (!candidate) throw new Error(`Failed to retrieve guest candidate ${candidateId}`)
  return candidate
}

export async function proposeGuestCandidate(
  db: Db,
  { proposerMemberId, matchId, name, now }: {
    proposerMemberId: string
    matchId: number
    name: string
    now: Date
  },
): Promise<Result<GuestCandidate,
  'MATCH_CANCELLED' | 'MATCH_FINISHED' | 'MATCH_LOCKED' | 'NOT_OPEN' | 'INVALID_NAME'
>> {
  return db.transaction(async tx => {
    const match = await lockMatch(tx, matchId)
    if (match?.status === 'cancelled') return err('MATCH_CANCELLED')
    if (match?.status === 'played') return err('MATCH_FINISHED')
    if (!match || isLocked(match, now)) return err('MATCH_LOCKED')
    if (now < match.signupOpensAt) return err('NOT_OPEN')

    const guestName = name.trim()
    if (guestName.length === 0 || guestName.length > MAX_NAME_LENGTH) return err('INVALID_NAME')

    const [inserted] = await tx.insert(guestCandidates)
      .values({ matchId, proposerMemberId, guestName, status: 'pending', createdAt: now, updatedAt: now })
      .returning({ id: guestCandidates.id })
    return ok(await readCandidate(tx, inserted.id))
  })
}

export async function withdrawGuestCandidate(
  db: Db,
  { candidateId, actorMemberId, now }: {
    candidateId: number
    actorMemberId: string
    now: Date
  },
): Promise<Result<GuestCandidate, 'NOT_FOUND' | 'NOT_OWNER' | 'CANDIDATE_NOT_PENDING' | 'MATCH_FINISHED'>> {
  return db.transaction(async tx => {
    const match = await lockMatchForCandidate(tx, candidateId)
    if (!match) return err('NOT_FOUND')

    const [candidate] = await tx.select().from(guestCandidates)
      .where(and(eq(guestCandidates.id, candidateId), eq(guestCandidates.matchId, match.id)))
      .for('update')
    if (!candidate) return err('NOT_FOUND')
    if (candidate.proposerMemberId !== actorMemberId) return err('NOT_OWNER')
    if (candidate.status !== 'pending') return err('CANDIDATE_NOT_PENDING')
    if (match.status === 'played' || match.status === 'cancelled') return err('MATCH_FINISHED')

    await tx.update(guestCandidates)
      .set({ status: 'withdrawn', updatedAt: now })
      .where(eq(guestCandidates.id, candidateId))
    return ok(await readCandidate(tx, candidateId))
  })
}

export async function approveGuestCandidate(
  db: Db,
  { candidateId, actorId, now, reason }: {
    candidateId: number
    actorId: string
    now: Date
    reason: string
  },
): Promise<Result<{ candidate: GuestCandidate; entry: Entry },
  'FORBIDDEN' | 'NOT_FOUND' | 'CANDIDATE_NOT_PENDING' | 'GUEST_PHASE_CLOSED' | 'MATCH_FINISHED' | 'INVALID_REASON'
>> {
  return db.transaction(async tx => {
    // Lock order: match, then users (actor and proposer, ascending), then the candidate.
    const [located] = await tx.select({
      matchId: guestCandidates.matchId,
      proposerMemberId: guestCandidates.proposerMemberId,
    }).from(guestCandidates).where(eq(guestCandidates.id, candidateId))
    if (!located) return err('NOT_FOUND')
    const match = await lockMatch(tx, located.matchId)
    if (!match) return err('NOT_FOUND')

    // Reciprocal decisions on different matches must take member locks in the same order.
    const memberIds = [...new Set([actorId, located.proposerMemberId])].sort()
    let actorRole: (typeof users.$inferSelect)['role'] | undefined
    for (const id of memberIds) {
      const [member] = await tx.select({ role: users.role }).from(users).where(eq(users.id, id)).for('update')
      if (id === actorId) actorRole = member?.role
    }
    if (actorRole !== 'admin') return err('FORBIDDEN')

    const [candidate] = await tx.select().from(guestCandidates)
      .where(and(eq(guestCandidates.id, candidateId), eq(guestCandidates.matchId, match.id)))
      .for('update')
    if (!candidate) return err('NOT_FOUND')
    if (match.status === 'played' || match.status === 'cancelled') return err('MATCH_FINISHED')
    if (now < match.guestPhaseAt) return err('GUEST_PHASE_CLOSED')
    if (candidate.status !== 'pending') return err('CANDIDATE_NOT_PENDING')

    const trimmedReason = reason.trim()
    // A locked match is an admin override: a reason is required and capacity is ignored.
    const locked = match.status === 'locked' || now >= match.lockAt
    let status: Entry['status']
    if (locked) {
      if (!isValidReason(trimmedReason)) return err('INVALID_REASON')
      status = 'confirmed'
    } else {
      status = await remainingSpots(tx, match) > 0 ? 'confirmed' : 'queued'
    }

    // No offerNext: the entry is confirmed because a spot was free, or queued behind the roster.
    const [inserted] = await tx.insert(entries).values({
      matchId: match.id,
      kind: 'guest',
      guestName: candidate.guestName,
      memberId: null,
      hostMemberId: candidate.proposerMemberId,
      status,
      createdAt: now,
      updatedAt: now,
    }).returning({ id: entries.id })

    const approved = {
      status: 'approved',
      entryId: inserted.id,
      decidedBy: actorId,
      decidedAt: now,
      updatedAt: now,
    } as const
    await tx.update(guestCandidates).set(approved).where(eq(guestCandidates.id, candidateId))
    await writeAudit(tx, {
      actorId,
      action: 'guest_candidate.approve',
      entity: 'guest_candidate',
      entityId: String(candidateId),
      detail: {
        guestName: candidate.guestName,
        proposerMemberId: candidate.proposerMemberId,
        entryId: inserted.id,
        entryStatus: status,
        // Only a locked match requires a reason; drop any pre-lock value so the
        // audit never records a rationale that was not asked for.
        reason: locked ? trimmedReason : '',
      },
      createdAt: now,
    })

    const [entry] = await tx.select().from(entries).where(eq(entries.id, inserted.id))
    if (!entry) throw new Error(`Failed to retrieve entry ${inserted.id}`)
    return ok({ candidate: { ...candidate, ...approved }, entry })
  })
}

export async function rejectGuestCandidate(
  db: Db,
  { candidateId, actorId, now }: {
    candidateId: number
    actorId: string
    now: Date
  },
): Promise<Result<GuestCandidate,
  'FORBIDDEN' | 'NOT_FOUND' | 'CANDIDATE_NOT_PENDING' | 'MATCH_FINISHED'
>> {
  return db.transaction(async tx => {
    // Lock order: match, actor, then the candidate.
    const match = await lockMatchForCandidate(tx, candidateId)
    if (!match) return err('NOT_FOUND')
    if (!await lockAdminActor(tx, actorId)) return err('FORBIDDEN')

    const [candidate] = await tx.select().from(guestCandidates)
      .where(and(eq(guestCandidates.id, candidateId), eq(guestCandidates.matchId, match.id)))
      .for('update')
    if (!candidate) return err('NOT_FOUND')
    if (match.status === 'played' || match.status === 'cancelled') return err('MATCH_FINISHED')
    if (candidate.status !== 'pending') return err('CANDIDATE_NOT_PENDING')

    // Rejection is allowed before the guest phase: a pending candidate holds no spot.
    const rejected = {
      status: 'rejected',
      decidedBy: actorId,
      decidedAt: now,
      updatedAt: now,
    } as const
    await tx.update(guestCandidates).set(rejected).where(eq(guestCandidates.id, candidateId))
    await writeAudit(tx, {
      actorId,
      action: 'guest_candidate.reject',
      entity: 'guest_candidate',
      entityId: String(candidateId),
      detail: { guestName: candidate.guestName, proposerMemberId: candidate.proposerMemberId },
      createdAt: now,
    })
    return ok({ ...candidate, ...rejected })
  })
}

export async function listMyGuestCandidates(
  db: Db,
  { matchId, memberId }: { matchId: number; memberId: string },
): Promise<GuestCandidateView[]> {
  const rows = await db.select({
    candidate: getTableColumns(guestCandidates),
    entryStatus: entries.status,
  }).from(guestCandidates)
    .leftJoin(entries, eq(guestCandidates.entryId, entries.id))
    .where(and(
      eq(guestCandidates.matchId, matchId),
      eq(guestCandidates.proposerMemberId, memberId),
    ))
    .orderBy(asc(guestCandidates.createdAt), asc(guestCandidates.id))

  return rows.map(({ candidate, entryStatus }) => ({ ...candidate, proposerName: null, entryStatus }))
}

export async function listGuestCandidates(db: Db, matchId: number): Promise<GuestCandidateView[]> {
  const rows = await db.select({
    candidate: getTableColumns(guestCandidates),
    proposerName: users.name,
    entryStatus: entries.status,
  }).from(guestCandidates)
    .leftJoin(users, eq(guestCandidates.proposerMemberId, users.id))
    .leftJoin(entries, eq(guestCandidates.entryId, entries.id))
    .where(eq(guestCandidates.matchId, matchId))
    .orderBy(asc(guestCandidates.createdAt), asc(guestCandidates.id))

  return rows.map(({ candidate, proposerName, entryStatus }) => ({
    ...candidate, proposerName, entryStatus,
  }))
}
