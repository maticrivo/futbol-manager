import { and, desc, eq, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Db } from '@/db'
import { bagDuties, entries, matches, users } from '@/db/schema'
import { err, ok, type Result } from '@/lib/result'
import { writeAudit } from './audit'
import { lockAdminActor } from './charges'
import { getSettings } from './settings'

export type BagDuty = typeof bagDuties.$inferSelect

export type BagHolder = { memberId: string; name: string | null; nickname: string | null }

export type BagDrawResult =
  | { duty: BagDuty; created: boolean }
  | { duty: null; created: false }

const holderActual = alias(users, 'bag_holder_actual')
const holderAssigned = alias(users, 'bag_holder_assigned')

/** The taker of the most recent earlier week; `before` is the viewing match's kickoff. */
export async function getBagHolder(
  db: Db,
  input: { before: Date },
): Promise<BagHolder | null> {
  const [row] = await db.select({
    actualMemberId: bagDuties.actualMemberId,
    actualName: holderActual.name,
    actualNickname: holderActual.nickname,
    assignedMemberId: bagDuties.assignedMemberId,
    assignedName: holderAssigned.name,
    assignedNickname: holderAssigned.nickname,
  }).from(bagDuties)
    .innerJoin(matches, eq(matches.id, bagDuties.matchId))
    .leftJoin(holderActual, eq(bagDuties.actualMemberId, holderActual.id))
    .leftJoin(holderAssigned, eq(bagDuties.assignedMemberId, holderAssigned.id))
    .where(and(
      lt(matches.kickoffAt, input.before),
      ne(matches.status, 'cancelled'),
      // An explicit "no one" record (recorded but empty) leaves the bag where it was.
      or(isNotNull(bagDuties.actualMemberId), isNull(bagDuties.recordedAt)),
    ))
    .orderBy(desc(matches.kickoffAt))
    .limit(1)

  if (!row) return null
  return row.actualMemberId
    ? { memberId: row.actualMemberId, name: row.actualName, nickname: row.actualNickname }
    : { memberId: row.assignedMemberId, name: row.assignedName, nickname: row.assignedNickname }
}

export async function getBagCredits(
  db: Db,
  input: { now: Date; memberIds: readonly string[] },
): Promise<Map<string, Date | null>> {
  const rows = await db
    .select({
      kickoffAt: matches.kickoffAt,
      creditedMemberId: sql<string>`coalesce(${bagDuties.actualMemberId}, ${bagDuties.assignedMemberId})`,
    })
    .from(bagDuties)
    .innerJoin(matches, eq(matches.id, bagDuties.matchId))
    .where(and(
      ne(matches.status, 'cancelled'),
      lt(matches.kickoffAt, input.now),
      // A late-drawn row credits nobody until an admin marks who really took it.
      or(isNotNull(bagDuties.actualMemberId), lte(bagDuties.assignedAt, matches.kickoffAt)),
    ))

  const credits = new Map<string, Date | null>(input.memberIds.map(id => [id, null]))
  for (const row of rows) {
    if (!credits.has(row.creditedMemberId)) continue
    const current = credits.get(row.creditedMemberId)
    if (!current || row.kickoffAt > current) {
      credits.set(row.creditedMemberId, row.kickoffAt)
    }
  }
  return credits
}

/** The moment the draw becomes eligible: the override or the global rule, never before the roster locks. */
export function resolveBagDrawAt(
  match: { bagDrawAt: Date | null; kickoffAt: Date; lockAt: Date },
  settings: { bagDrawMinutesBeforeKickoff: number },
): Date {
  const candidate = match.bagDrawAt
    ?? new Date(match.kickoffAt.getTime() - settings.bagDrawMinutesBeforeKickoff * 60_000)
  return new Date(Math.max(candidate.getTime(), match.lockAt.getTime()))
}

/** Picks from the least-recently-credited tier; never-credited members come first. */function pickMember(
  candidates: readonly string[],
  credits: Map<string, Date | null>,
  random: () => number,
): string {
  const never = candidates.filter(id => credits.get(id) == null)
  let tier: readonly string[] = never
  if (never.length === 0) {
    let oldest = Infinity
    for (const id of candidates) {
      oldest = Math.min(oldest, credits.get(id)!.getTime())
    }
    tier = candidates.filter(id => credits.get(id)!.getTime() === oldest)
  }
  const index = Math.min(tier.length - 1, Math.floor(random() * tier.length))
  return tier[index]
}

export async function ensureBagDuty(
  db: Db,
  input: { matchId: number; now: Date; random?: () => number; force?: boolean },
): Promise<BagDrawResult> {
  const { matchId, now, random = Math.random, force = false } = input

  // One row per match: once it exists there is nothing to draw, and callers
  // (ticks and page loads) avoid rescanning the credit history.
  const [existing] = await db.select().from(bagDuties).where(eq(bagDuties.matchId, matchId))
  if (existing) return { duty: existing, created: false }

  const [match] = await db.select().from(matches).where(eq(matches.id, matchId))
  if (!match) return { duty: null, created: false }
  if (match.status === 'cancelled' || match.status === 'played') return { duty: null, created: false }

  // The draw window is [drawAt, kickoff): a tick that first sees the match
  // at or after kickoff must not fabricate a late assignment. A forced draw
  // skips only the opening edge, for the admin's on-demand button.
  const settings = await getSettings(db)
  const drawAt = resolveBagDrawAt(match, settings)
  if (!force && now.getTime() < drawAt.getTime()) return { duty: null, created: false }
  if (now.getTime() >= match.kickoffAt.getTime()) return { duty: null, created: false }

  return insertBagDuty(db, match, now, random)
}

/** Eligibility, credits, picks and the unique-constraint-guarded insert, shared by both draw paths. */
async function insertBagDuty(
  db: Db,
  match: typeof matches.$inferSelect,
  now: Date,
  random: () => number,
): Promise<BagDrawResult> {
  const rows = await db
    .select({ memberId: entries.memberId })
    .from(entries)
    .where(and(
      eq(entries.matchId, match.id),
      eq(entries.status, 'confirmed'),
      eq(entries.kind, 'member'),
      isNotNull(entries.memberId),
    ))
  const eligible = rows.map(row => row.memberId!)
  if (eligible.length === 0) return { duty: null, created: false }

  const credits = await getBagCredits(db, { now, memberIds: eligible })
  const assignedMemberId = pickMember(eligible, credits, random)
  const backupCandidates = eligible.filter(id => id !== assignedMemberId)
  const backupMemberId = backupCandidates.length ? pickMember(backupCandidates, credits, random) : null

  const [inserted] = await db
    .insert(bagDuties)
    .values({ matchId: match.id, assignedMemberId, backupMemberId, assignedAt: now })
    .onConflictDoNothing({ target: bagDuties.matchId })
    .returning()
  if (inserted) return { duty: inserted, created: true }

  const [raced] = await db.select().from(bagDuties).where(eq(bagDuties.matchId, match.id))
  return raced ? { duty: raced, created: false } : { duty: null, created: false }
}

export async function drawBagNow(
  db: Db,
  input: { actorId: string; matchId: number; now: Date; random?: () => number },
): Promise<Result<BagDuty, 'FORBIDDEN' | 'NOT_FOUND' | 'MATCH_FINISHED' | 'TOO_LATE' | 'ALREADY_DRAWN' | 'NO_ELIGIBLE_MEMBERS'>> {
  const { actorId, matchId, now, random = Math.random } = input

  const [actor] = await db.select({ role: users.role }).from(users).where(eq(users.id, actorId))
  if (actor?.role !== 'admin') return err('FORBIDDEN')

  const [match] = await db.select().from(matches).where(eq(matches.id, matchId))
  if (!match) return err('NOT_FOUND')
  if (match.status === 'cancelled' || match.status === 'played') return err('MATCH_FINISHED')
  if (now.getTime() >= match.kickoffAt.getTime()) return err('TOO_LATE')

  const [existing] = await db.select().from(bagDuties).where(eq(bagDuties.matchId, matchId))
  if (existing) return err('ALREADY_DRAWN')

  const drawn = await insertBagDuty(db, match, now, random)
  if (!drawn.duty) return err('NO_ELIGIBLE_MEMBERS')
  if (!drawn.created) return err('ALREADY_DRAWN')

  await writeAudit(db, {
    actorId,
    action: 'bag.draw',
    entity: 'bag_duty',
    entityId: String(drawn.duty.id),
    detail: { assignedMemberId: drawn.duty.assignedMemberId, backupMemberId: drawn.duty.backupMemberId },
    createdAt: now,
  })

  return ok(drawn.duty)
}

export async function recordBagTaker(
  db: Db,
  input: { actorId: string; matchId: number; memberId: string | null; now: Date },
): Promise<Result<BagDuty, 'FORBIDDEN' | 'NOT_FOUND' | 'TOO_EARLY' | 'NOT_IN_ROSTER' | 'MATCH_CANCELLED'>> {
  const { actorId, matchId, memberId, now } = input

  return db.transaction(async tx => {
    const [match] = await tx.select().from(matches).where(eq(matches.id, matchId)).for('update')
    if (!await lockAdminActor(tx, actorId)) return err('FORBIDDEN')
    if (!match) return err('NOT_FOUND')
    if (match.status === 'cancelled') return err('MATCH_CANCELLED')
    if (now.getTime() < match.kickoffAt.getTime()) return err('TOO_EARLY')

    const [duty] = await tx.select().from(bagDuties).where(eq(bagDuties.matchId, matchId)).for('update')

    if (memberId !== null) {
      const [entry] = await tx.select({ id: entries.id }).from(entries).where(and(
        eq(entries.matchId, matchId),
        eq(entries.status, 'confirmed'),
        eq(entries.kind, 'member'),
        eq(entries.memberId, memberId),
      ))
      if (!entry) return err('NOT_IN_ROSTER')
    }

    // The draw window can be missed (late tick, late schedule). Recording the
    // taker then creates the row so the week still counts for fairness.
    if (!duty) {
      if (memberId === null) return err('NOT_FOUND')
      const [created] = await tx.insert(bagDuties).values({
        matchId,
        assignedMemberId: memberId,
        actualMemberId: memberId,
        assignedAt: now,
        recordedBy: actorId,
        recordedAt: now,
      }).returning()

      await writeAudit(tx, {
        actorId,
        action: 'bag.record',
        entity: 'bag_duty',
        entityId: String(created.id),
        detail: { previous: null, actual: memberId },
        createdAt: now,
      })

      return ok(created)
    }

    const [updated] = await tx.update(bagDuties)
      .set({ actualMemberId: memberId, recordedBy: actorId, recordedAt: now, updatedAt: now })
      .where(eq(bagDuties.id, duty.id))
      .returning()

    await writeAudit(tx, {
      actorId,
      action: 'bag.record',
      entity: 'bag_duty',
      entityId: String(duty.id),
      detail: { previous: duty.actualMemberId, actual: memberId },
      createdAt: now,
    })

    return ok(updated)
  })
}
