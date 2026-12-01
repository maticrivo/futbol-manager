import { and, asc, eq, getTableColumns } from 'drizzle-orm'
import type { Db, Tx } from '@/db'
import { entries, guestCandidates, matches, users } from '@/db/schema'
import { err, ok, type Result } from '@/lib/result'
import { isLocked, lockMatch, type Entry } from './entries'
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
