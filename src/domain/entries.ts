import { and, count, eq, inArray } from 'drizzle-orm'
import type { Db, Executor, Tx } from '@/db'
import { entries, matches } from '@/db/schema'
import { err, ok, type Result } from '@/lib/result'
import type { Match } from './matches'
import { responseOf } from './responses'

export type Entry = typeof entries.$inferSelect
export type EntryView = Entry & { memberName: string | null; memberNickname: string | null; memberImage: string | null }

async function countByStatus(db: Db, matchId: number, status: Entry['status']): Promise<number> {
  const [row] = await db.select({ total: count() }).from(entries)
    .where(and(eq(entries.matchId, matchId), eq(entries.status, status)))
  return Number(row.total)
}

export function confirmedCount(db: Db, matchId: number): Promise<number> {
  return countByStatus(db, matchId, 'confirmed')
}

export function pendingOfferCount(db: Db, matchId: number): Promise<number> {
  return countByStatus(db, matchId, 'offered')
}

export async function remainingSpots(executor: Executor, match: Match): Promise<number> {
  // A locking read sees commits made while this transaction waited for the match.
  const rows = await executor.select({ id: entries.id }).from(entries)
    .where(and(eq(entries.matchId, match.id), inArray(entries.status, ['confirmed', 'offered'])))
    .for('update')
  return Math.max(0, match.capacity - rows.length)
}

export async function freeSpots(db: Db, matchId: number, executor?: Executor): Promise<number> {
  if (executor) {
    const match = await lockMatch(executor, matchId)
    return match ? remainingSpots(executor, match) : 0
  }

  const [roster] = await db.select({ capacity: matches.capacity, occupied: count(entries.id) })
    .from(matches)
    .leftJoin(entries, and(eq(entries.matchId, matches.id), inArray(entries.status, ['confirmed', 'offered'])))
    .where(eq(matches.id, matchId))
    .groupBy(matches.id, matches.capacity)
  return roster ? Math.max(0, roster.capacity - Number(roster.occupied)) : 0
}

export async function lockMatch(executor: Executor, matchId: number): Promise<Match | undefined> {
  const [match] = await executor.select().from(matches).where(eq(matches.id, matchId)).for('update')
  return match
}

export async function lockMatchForEntry(tx: Tx, entryId: number): Promise<Match | undefined> {
  // The scalar lookup only locates the parent; FOR UPDATE locks the match,
  // not the subquery's entry. Read the entry itself after taking that lock.
  const matchId = tx.select({ matchId: entries.matchId }).from(entries).where(eq(entries.id, entryId))
  const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update')
  return match
}

async function readEntry(tx: Tx, entryId: number): Promise<Entry> {
  const [entry] = await tx.select().from(entries).where(eq(entries.id, entryId)).for('update')
  if (!entry) throw new Error(`Failed to retrieve entry ${entryId}`)
  return entry
}

export function isLocked(match: Match, now: Date): boolean {
  return match.status !== 'scheduled' || now >= match.lockAt
}

export async function signup(
  db: Db,
  { memberId, matchId, now }: { memberId: string; matchId: number; now: Date },
): Promise<Result<Entry, 'MATCH_LOCKED' | 'NOT_OPEN' | 'FULL' | 'ALREADY_SIGNED_UP' | 'MATCH_CANCELLED'>> {
  return db.transaction(async tx => {
    const match = await lockMatch(tx, matchId)
    if (match?.status === 'cancelled') return err('MATCH_CANCELLED')
    if (!match || isLocked(match, now)) return err('MATCH_LOCKED')
    if (now < match.signupOpensAt) return err('NOT_OPEN')

    const [existing] = await tx.select().from(entries)
      .where(and(eq(entries.matchId, match.id), eq(entries.memberId, memberId))).for('update')
    if (existing && ['confirmed', 'queued', 'offered'].includes(existing.status)) {
      return err('ALREADY_SIGNED_UP')
    }
    if (await remainingSpots(tx, match) <= 0) return err('FULL')

    if (existing) {
      // Rejoining lists the member by when they last joined, not their first attempt.
      await tx.update(entries)
        .set({
          status: 'confirmed', offeredAt: null, offerExpiresAt: null, createdAt: now, updatedAt: now,
          withdrawReason: null, withdrawReasonPending: false,
        })
        .where(eq(entries.id, existing.id))
      return ok(await readEntry(tx, existing.id))
    }

    const [inserted] = await tx.insert(entries)
      .values({ matchId, memberId, kind: 'member', status: 'confirmed', createdAt: now, updatedAt: now })
      .returning({ id: entries.id })
    return ok(await readEntry(tx, inserted.id))
  })
}

export async function withdraw(
  db: Db,
  { entryId, actorMemberId, now }: { entryId: number; actorMemberId: string; now: Date },
): Promise<Result<Entry, 'NOT_FOUND' | 'NOT_OWNER' | 'LOCKED' | 'NOT_WITHDRAWABLE'>> {
  return db.transaction(async tx => {
    const match = await lockMatchForEntry(tx, entryId)
    if (!match) return err('NOT_FOUND')
    const [entry] = await tx.select().from(entries)
      .where(and(eq(entries.id, entryId), eq(entries.matchId, match.id))).for('update')
    if (!entry) return err('NOT_FOUND')
    if (entry.memberId !== actorMemberId) return err('NOT_OWNER')
    if (entry.status !== 'confirmed') return err('NOT_WITHDRAWABLE')
    if (isLocked(match, now)) return err('LOCKED')

    const update = { status: 'withdrawn', withdrawReason: null, withdrawReasonPending: true, updatedAt: now } as const
    await tx.update(entries).set(update).where(eq(entries.id, entryId))
    const { offerNext } = await import('./queue')
    await offerNext(db, match.id, now, tx)
    return ok(await readEntry(tx, entryId))
  })
}

export async function updateWithdrawReason(
  db: Db,
  { entryId, actorMemberId, now, reason }: { entryId: number; actorMemberId: string; now: Date; reason: string | null },
): Promise<Result<Entry, 'NOT_FOUND' | 'NOT_OWNER' | 'NOT_WITHDRAWN'>> {
  return db.transaction(async tx => {
    const [entry] = await tx.select().from(entries)
      .where(eq(entries.id, entryId)).for('update')
    if (!entry) return err('NOT_FOUND')
    if (entry.memberId !== actorMemberId) return err('NOT_OWNER')
    if (entry.status !== 'withdrawn') return err('NOT_WITHDRAWN')

    const update = { withdrawReason: reason, withdrawReasonPending: false, updatedAt: now } as const
    await tx.update(entries).set(update).where(eq(entries.id, entryId))
    return ok(await readEntry(tx, entryId))
  })
}

type AnswerInput = { memberId: string; matchId: number; now: Date }
type AnswerClosed = 'MATCH_CANCELLED' | 'MATCH_LOCKED' | 'NOT_OPEN'

/** Answers "No voy". A held spot or offer passes to the queue, as a withdrawal does. */
export async function decline(
  db: Db,
  { memberId, matchId, now }: AnswerInput,
): Promise<Result<Entry, AnswerClosed>> {
  return db.transaction(async tx => {
    const match = await lockMatch(tx, matchId)
    if (match?.status === 'cancelled') return err('MATCH_CANCELLED')
    if (!match || isLocked(match, now)) return err('MATCH_LOCKED')
    if (now < match.signupOpensAt) return err('NOT_OPEN')

    const [existing] = await tx.select().from(entries)
      .where(and(eq(entries.matchId, match.id), eq(entries.memberId, memberId))).for('update')
    if (existing?.status === 'declined') return ok(existing)

    const declined = {
      status: 'declined', withdrawReason: null, withdrawReasonPending: true,
      offeredAt: null, offerExpiresAt: null, updatedAt: now,
    } as const
    if (!existing) {
      const [inserted] = await tx.insert(entries)
        .values({ matchId, memberId, kind: 'member', ...declined, createdAt: now })
        .returning({ id: entries.id })
      return ok(await readEntry(tx, inserted.id))
    }

    await tx.update(entries).set(declined).where(eq(entries.id, existing.id))
    if (existing.status === 'confirmed' || existing.status === 'offered') {
      const { offerNext } = await import('./queue')
      await offerNext(db, match.id, now, tx)
    }
    return ok(await readEntry(tx, existing.id))
  })
}

// The reason is metadata on an answer already given, so it can still be recorded
// after the roster locks (the prompt may have waited in an open tab).
export async function updateDeclineReason(
  db: Db,
  { memberId, matchId, now, reason }: { memberId: string; matchId: number; now: Date; reason: string | null },
): Promise<Result<Entry, 'NOT_FOUND' | 'NOT_DECLINED'>> {
  return db.transaction(async tx => {
    const [entry] = await tx.select().from(entries)
      .where(and(eq(entries.matchId, matchId), eq(entries.memberId, memberId))).for('update')
    if (!entry) return err('NOT_FOUND')
    if (entry.status !== 'declined') return err('NOT_DECLINED')

    const update = { withdrawReason: reason, withdrawReasonPending: false, updatedAt: now } as const
    await tx.update(entries).set(update).where(eq(entries.id, entry.id))
    return ok(await readEntry(tx, entry.id))
  })
}

/** Takes back a "No voy", leaving the member undecided. Returns null when there is nothing to clear. */
export async function clearDecline(
  db: Db,
  { memberId, matchId, now }: AnswerInput,
): Promise<Result<Entry | null, 'NOT_DECLINED' | AnswerClosed>> {
  return db.transaction(async tx => {
    const match = await lockMatch(tx, matchId)
    if (match?.status === 'cancelled') return err('MATCH_CANCELLED')
    if (!match || isLocked(match, now)) return err('MATCH_LOCKED')
    if (now < match.signupOpensAt) return err('NOT_OPEN')

    const [existing] = await tx.select().from(entries)
      .where(and(eq(entries.matchId, match.id), eq(entries.memberId, memberId))).for('update')
    if (!existing) return ok(null)
    if (responseOf(existing.status) === 'going') return err('NOT_DECLINED')
    if (existing.status !== 'declined') return ok(existing)

    await tx.update(entries).set({ status: 'withdrawn', withdrawReasonPending: false, updatedAt: now }).where(eq(entries.id, existing.id))
    return ok(await readEntry(tx, existing.id))
  })
}

export async function removeGuest(
  db: Db,
  { entryId, actorMemberId, asAdmin, now }: { entryId: number; actorMemberId: string; asAdmin?: boolean; now: Date },
): Promise<Result<Entry, 'NOT_FOUND' | 'NOT_OWNER' | 'LOCKED' | 'NOT_GUEST'>> {
  return db.transaction(async tx => {
    const match = await lockMatchForEntry(tx, entryId)
    if (!match) return err('NOT_FOUND')
    const [entry] = await tx.select().from(entries)
      .where(and(
        eq(entries.id, entryId), eq(entries.matchId, match.id),
        inArray(entries.status, ['confirmed', 'queued', 'offered']),
      )).for('update')
    if (!entry) return err('NOT_FOUND')
    if (entry.kind !== 'guest') return err('NOT_GUEST')
    if (entry.hostMemberId !== actorMemberId && asAdmin !== true) return err('NOT_OWNER')
    if (isLocked(match, now)) return err('LOCKED')

    await tx.update(entries).set({ status: 'removed', updatedAt: now }).where(eq(entries.id, entryId))
    const { offerNext } = await import('./queue')
    await offerNext(db, match.id, now, tx)
    return ok(await readEntry(tx, entryId))
  })
}
