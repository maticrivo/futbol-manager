import { and, eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { auditLog, bagDuties, entries, matches, settings, users } from '@/db/schema'
import { ensureBagDuty, getBagCredits, getBagHolder, recordBagTaker, drawBagNow } from '@/domain/bag'
import { signup } from '@/domain/entries'
import { createMatchForDate } from '@/domain/matches'
import { resetDb, testDb, insertGuest } from '../db'

beforeEach(resetDb)

async function makeMembers(...names: string[]): Promise<string[]> {
  const rows = await testDb.insert(users)
    .values(names.map(name => ({ name, status: 'active' as const }))).returning({ id: users.id })
  return rows.map(row => row.id)
}

async function setDuty(
  matchDate: string, assigned: string, actual: string | null, cancelled = false,
): Promise<Date> {
  const match = await createMatchForDate(testDb, matchDate)
  if (cancelled) {
    await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, match.id))
  }
  await testDb.insert(bagDuties).values({
    matchId: match.id, assignedMemberId: assigned, actualMemberId: actual, assignedAt: match.kickoffAt,
  })
  return match.kickoffAt
}

const now = new Date('2027-03-29T12:00:00Z')

it('credits the actual taker over the assignee', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  const kickoff = await setDuty('2027-03-16', ana, beto)
  const credits = await getBagCredits(testDb, { now, memberIds: [ana, beto] })
  expect(credits.get(ana)).toBeNull()
  expect(credits.get(beto)?.toISOString()).toBe(kickoff.toISOString())
})

it('credits the assignee when the match was never recorded', async () => {
  const [ana] = await makeMembers('Ana')
  const kickoff = await setDuty('2027-03-23', ana, null)
  expect((await getBagCredits(testDb, { now, memberIds: [ana] })).get(ana)?.toISOString())
    .toBe(kickoff.toISOString())
})

it('ignores cancelled and future matches', async () => {
  const [ana] = await makeMembers('Ana')
  await setDuty('2027-03-09', ana, null, true)
  await setDuty('2027-04-06', ana, null)
  expect((await getBagCredits(testDb, { now, memberIds: [ana] })).get(ana)).toBeNull()
})

it('ignores a late unmarked duty but credits a marked one', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  const unmarked = await createMatchForDate(testDb, '2027-03-16')
  await testDb.insert(bagDuties).values({
    matchId: unmarked.id,
    assignedMemberId: ana,
    assignedAt: new Date(unmarked.kickoffAt.getTime() + 60_000),
  })
  expect((await getBagCredits(testDb, { now, memberIds: [ana] })).get(ana)).toBeNull()

  const marked = await createMatchForDate(testDb, '2027-03-23')
  await testDb.insert(bagDuties).values({
    matchId: marked.id,
    assignedMemberId: ana,
    actualMemberId: beto,
    assignedAt: new Date(marked.kickoffAt.getTime() + 60_000),
  })
  const credits = await getBagCredits(testDb, { now, memberIds: [ana, beto] })
  expect(credits.get(ana)).toBeNull()
  expect(credits.get(beto)?.toISOString()).toBe(marked.kickoffAt.toISOString())
})

it('keeps the latest kickoff when a member has several duties', async () => {
  const [ana] = await makeMembers('Ana')
  await setDuty('2027-03-09', ana, null)
  const latest = await setDuty('2027-03-23', ana, null)
  expect((await getBagCredits(testDb, { now, memberIds: [ana] })).get(ana)?.toISOString())
    .toBe(latest.toISOString())
})

const signupNow = new Date('2027-03-27T10:00:00Z')

async function signedUpMatch(matchDate: string, names: string[]): Promise<{ matchId: number; ids: string[] }> {
  const match = await createMatchForDate(testDb, matchDate)
  const ids = names.length ? await makeMembers(...names) : []
  for (const id of ids) {
    const signed = await signup(testDb, { memberId: id, matchId: match.id, now: signupNow })
    if (!signed.ok) throw new Error(signed.code)
  }
  return { matchId: match.id, ids }
}

async function kickoffOf(matchId: number): Promise<Date> {
  const [match] = await testDb.select().from(matches).where(eq(matches.id, matchId))
  return match.kickoffAt
}

const oneHourBefore = (kickoff: Date) => new Date(kickoff.getTime() - 60 * 60_000)

it('draws nobody before the hour before kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const early = new Date(oneHourBefore(await kickoffOf(matchId)).getTime() - 1)
  expect((await ensureBagDuty(testDb, { matchId, now: early })).duty).toBeNull()
})

it('draws at exactly one hour before kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const at = oneHourBefore(await kickoffOf(matchId))
  const result = await ensureBagDuty(testDb, { matchId, now: at, random: () => 0 })
  expect(result.created).toBe(true)
  expect(result.duty?.assignedMemberId).toBeTruthy()
})

it('never draws at or after kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)

  expect((await ensureBagDuty(testDb, { matchId, now: kickoff })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: new Date(kickoff.getTime() + 60_000) })).duty).toBeNull()
  expect(await testDb.select().from(bagDuties)).toHaveLength(0)
})

it('assigns a member and a different backup', async () => {
  const { matchId, ids } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const result = await ensureBagDuty(testDb, { matchId, now: oneHourBefore(await kickoffOf(matchId)), random: () => 0 })
  expect(result.created).toBe(true)
  expect(ids).toContain(result.duty?.assignedMemberId)
  expect(result.duty?.backupMemberId).not.toBe(result.duty?.assignedMemberId)
})

it('picks the never-credited member over a credited one', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-23', ana, null)
  const match = await createMatchForDate(testDb, '2027-03-30')
  for (const id of [ana, beto]) await signup(testDb, { memberId: id, matchId: match.id, now: signupNow })
  const result = await ensureBagDuty(testDb, {
    matchId: match.id, now: oneHourBefore(match.kickoffAt), random: () => 0,
  })
  expect(result.duty?.assignedMemberId).toBe(beto)
})

it('repeats with whoever took it longest ago once everyone has taken it', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-09', ana, null)
  await setDuty('2027-03-23', beto, null)
  const match = await createMatchForDate(testDb, '2027-03-30')
  for (const id of [ana, beto]) await signup(testDb, { memberId: id, matchId: match.id, now: signupNow })
  const result = await ensureBagDuty(testDb, { matchId: match.id, now: oneHourBefore(match.kickoffAt) })
  expect(result.duty?.assignedMemberId).toBe(ana)
})

it('assigns the never-credited member and backs up the one with the oldest credit', async () => {
  const [ana, beto, caro] = await makeMembers('Ana', 'Beto', 'Caro')
  await setDuty('2027-03-09', ana, null)
  await setDuty('2027-03-23', beto, null)
  const match = await createMatchForDate(testDb, '2027-03-30')
  for (const id of [ana, beto, caro]) {
    await signup(testDb, { memberId: id, matchId: match.id, now: signupNow })
  }

  const result = await ensureBagDuty(testDb, {
    matchId: match.id, now: oneHourBefore(match.kickoffAt), random: () => 0,
  })
  expect(result.duty?.assignedMemberId).toBe(caro)
  expect(result.duty?.backupMemberId).toBe(ana)
})

it('creates one row under concurrent draws and reports a single creation', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const at = oneHourBefore(await kickoffOf(matchId))

  const [a, b] = await Promise.all([
    ensureBagDuty(testDb, { matchId, now: at, random: () => 0 }),
    ensureBagDuty(testDb, { matchId, now: at, random: () => 0 }),
  ])

  expect([a.created, b.created].filter(Boolean)).toHaveLength(1)
  expect(a.duty?.id).toBe(b.duty?.id)
  expect(await testDb.select().from(bagDuties)).toHaveLength(1)
})

it('moves the draw window with the global setting', async () => {
  await testDb.insert(settings).values({ key: 'bagDrawMinutesBeforeKickoff', value: '180' })
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)

  expect((await ensureBagDuty(testDb, { matchId, now: new Date(kickoff.getTime() - 180 * 60_000 - 1) })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: new Date(kickoff.getTime() - 180 * 60_000) })).created).toBe(true)
})

it('lets a per-match override settle the draw three hours before kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const [match] = await testDb.select().from(matches).where(eq(matches.id, matchId))
  const override = new Date(match.kickoffAt.getTime() - 3 * 60 * 60_000)
  await testDb.update(matches).set({ bagDrawAt: override }).where(eq(matches.id, matchId))

  expect((await ensureBagDuty(testDb, { matchId, now: new Date(override.getTime() - 1) })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: override, random: () => 0 })).created).toBe(true)
})

it('waits for the roster lock even when the setting points earlier', async () => {
  await testDb.insert(settings).values({ key: 'bagDrawMinutesBeforeKickoff', value: '1440' })
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const [match] = await testDb.select().from(matches).where(eq(matches.id, matchId))

  expect((await ensureBagDuty(testDb, { matchId, now: new Date(match.lockAt.getTime() - 1) })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: match.lockAt })).created).toBe(true)
})

it('forces a draw outside the window but never at or after kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)
  const fourDaysBefore = new Date(kickoff.getTime() - 4 * 24 * 60 * 60_000)

  expect((await ensureBagDuty(testDb, { matchId, now: fourDaysBefore })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: fourDaysBefore, force: true })).created).toBe(true)

  const other = await createMatchForDate(testDb, '2027-04-06')
  const [otherMember] = await makeMembers('Caro')
  await testDb.insert(entries).values({ matchId: other.id, memberId: otherMember, kind: 'member', status: 'confirmed' })
  expect((await ensureBagDuty(testDb, { matchId: other.id, now: other.kickoffAt, force: true })).duty).toBeNull()
})

it('never draws twice, even if the assignee leaves the roster', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const at = oneHourBefore(await kickoffOf(matchId))
  const first = await ensureBagDuty(testDb, { matchId, now: at, random: () => 0 })
  await testDb.update(entries).set({ status: 'removed' })
    .where(and(eq(entries.matchId, matchId), eq(entries.memberId, first.duty!.assignedMemberId)))
  const second = await ensureBagDuty(testDb, { matchId, now: at })
  expect(first.created).toBe(true)
  expect(second.created).toBe(false)
  expect(second.duty?.id).toBe(first.duty?.id)
  expect(second.duty?.assignedMemberId).toBe(first.duty?.assignedMemberId)
})

it('leaves no backup when only one member is signed up', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const result = await ensureBagDuty(testDb, { matchId, now: oneHourBefore(await kickoffOf(matchId)) })
  expect(result.duty?.backupMemberId).toBeNull()
})

it('ignores guests and cancelled matches', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const [host] = await makeMembers('Host')
  await insertGuest(testDb, { hostMemberId: host, matchId: match.id, name: 'Guest', now: new Date('2027-03-29T12:00:00Z') })
  expect((await ensureBagDuty(testDb, { matchId: match.id, now: oneHourBefore(match.kickoffAt) })).duty).toBeNull()

  const other = await createMatchForDate(testDb, '2027-04-06')
  const [ana] = await makeMembers('Ana')
  await signup(testDb, { memberId: ana, matchId: other.id, now: signupNow })
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, other.id))
  expect((await ensureBagDuty(testDb, { matchId: other.id, now: oneHourBefore(other.kickoffAt) })).duty).toBeNull()

  const played = await createMatchForDate(testDb, '2027-04-13')
  await signup(testDb, { memberId: ana, matchId: played.id, now: signupNow })
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, played.id))
  expect((await ensureBagDuty(testDb, { matchId: played.id, now: oneHourBefore(played.kickoffAt) })).duty).toBeNull()
})

it('draws on demand before the window, once, with an audit entry', async () => {
  const [admin] = await makeMembers('Boss')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const kickoff = await kickoffOf(matchId)
  const early = new Date(kickoff.getTime() - 4 * 24 * 60 * 60_000)

  const drawn = await drawBagNow(testDb, { actorId: admin, matchId, now: early, random: () => 0 })
  expect(drawn.ok).toBe(true)
  expect(drawn.ok && drawn.value.assignedAt.toISOString()).toBe(early.toISOString())

  expect(await drawBagNow(testDb, { actorId: admin, matchId, now: early }))
    .toEqual({ ok: false, code: 'ALREADY_DRAWN' })
  expect(await testDb.select().from(bagDuties)).toHaveLength(1)

  const [audit] = await testDb.select().from(auditLog).where(eq(auditLog.action, 'bag.draw'))
  expect(audit.entityId).toBe(String(drawn.ok && drawn.value.id))
})

it('refuses non-admins, missing matches, finished matches, kickoff and empty rosters', async () => {
  const [admin, ana] = await makeMembers('Boss', 'Ana')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)
  const early = new Date(kickoff.getTime() - 60 * 60_000)

  expect(await drawBagNow(testDb, { actorId: ana, matchId, now: early })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await drawBagNow(testDb, { actorId: admin, matchId: 999999, now: early })).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await drawBagNow(testDb, { actorId: admin, matchId, now: kickoff })).toEqual({ ok: false, code: 'TOO_LATE' })

  const empty = await createMatchForDate(testDb, '2027-04-06')
  expect(await drawBagNow(testDb, { actorId: admin, matchId: empty.id, now: new Date('2027-04-05T10:00:00Z') }))
    .toEqual({ ok: false, code: 'NO_ELIGIBLE_MEMBERS' })

  const played = await createMatchForDate(testDb, '2027-04-13')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, played.id))
  expect(await drawBagNow(testDb, { actorId: admin, matchId: played.id, now: early }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
  expect(await testDb.select().from(bagDuties)).toHaveLength(0)
})

it('creates one row when two admins draw at the same time', async () => {
  const [admin] = await makeMembers('Boss')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const early = new Date((await kickoffOf(matchId)).getTime() - 4 * 24 * 60 * 60_000)

  const results = await Promise.all([
    drawBagNow(testDb, { actorId: admin, matchId, now: early, random: () => 0 }),
    drawBagNow(testDb, { actorId: admin, matchId, now: early, random: () => 0 }),
  ])

  expect(results.filter(r => r.ok)).toHaveLength(1)
  expect(await testDb.select().from(bagDuties)).toHaveLength(1)
})

it('lets an admin record and correct who took the bag', async () => {
  const [admin, ana, beto] = await makeMembers('Boss', 'Ana', 'Beto')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const match = await createMatchForDate(testDb, '2027-03-30')
  for (const id of [ana, beto]) await signup(testDb, { memberId: id, matchId: match.id, now: signupNow })
  await ensureBagDuty(testDb, { matchId: match.id, now: oneHourBefore(match.kickoffAt) })

  const early = await recordBagTaker(testDb, {
    actorId: admin, matchId: match.id, memberId: ana, now: oneHourBefore(match.kickoffAt),
  })
  expect(early).toEqual({ ok: false, code: 'TOO_EARLY' })

  const recorded = await recordBagTaker(testDb, { actorId: admin, matchId: match.id, memberId: ana, now: match.kickoffAt })
  expect(recorded.ok && recorded.value.actualMemberId).toBe(ana)

  const corrected = await recordBagTaker(testDb, { actorId: admin, matchId: match.id, memberId: beto, now: match.kickoffAt })
  expect(corrected.ok && corrected.value.actualMemberId).toBe(beto)
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'bag.record'))).toHaveLength(2)
})

it('rejects non-admins and non-roster members, and allows clearing', async () => {
  const [admin, ana, outsider] = await makeMembers('Boss', 'Ana', 'Outsider')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const match = await createMatchForDate(testDb, '2027-03-30')
  await signup(testDb, { memberId: ana, matchId: match.id, now: signupNow })
  await ensureBagDuty(testDb, { matchId: match.id, now: oneHourBefore(match.kickoffAt) })

  expect(await recordBagTaker(testDb, { actorId: ana, matchId: match.id, memberId: ana, now: match.kickoffAt }))
    .toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await recordBagTaker(testDb, { actorId: admin, matchId: match.id, memberId: outsider, now: match.kickoffAt }))
    .toEqual({ ok: false, code: 'NOT_IN_ROSTER' })
  const cleared = await recordBagTaker(testDb, { actorId: admin, matchId: match.id, memberId: null, now: match.kickoffAt })
  expect(cleared.ok && cleared.value.actualMemberId).toBeNull()
})

it('backs a missed draw with a recorded row that credits the taker', async () => {
  const [admin, ana] = await makeMembers('Boss', 'Ana')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const match = await createMatchForDate(testDb, '2027-03-30')
  await signup(testDb, { memberId: ana, matchId: match.id, now: signupNow })

  const late = new Date(match.kickoffAt.getTime() + 2 * 60 * 60_000)
  const recorded = await recordBagTaker(testDb, { actorId: admin, matchId: match.id, memberId: ana, now: late })

  expect(recorded.ok).toBe(true)
  expect(recorded.ok && recorded.value.assignedMemberId).toBe(ana)
  expect(recorded.ok && recorded.value.actualMemberId).toBe(ana)
  expect(recorded.ok && recorded.value.assignedAt.toISOString()).toBe(late.toISOString())
  expect(recorded.ok && recorded.value.recordedBy).toBe(admin)
  expect(recorded.ok && recorded.value.recordedAt?.toISOString()).toBe(late.toISOString())

  const [audit] = await testDb.select().from(auditLog).where(eq(auditLog.action, 'bag.record'))
  expect(audit.detail).toEqual({ previous: null, actual: ana })

  const credits = await getBagCredits(testDb, {
    now: new Date('2027-04-01T12:00:00Z'), memberIds: [ana],
  })
  expect(credits.get(ana)?.toISOString()).toBe(match.kickoffAt.toISOString())
})

it('cannot clear a record when no duty exists', async () => {
  const [admin, ana] = await makeMembers('Boss', 'Ana')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const match = await createMatchForDate(testDb, '2027-03-30')
  await signup(testDb, { memberId: ana, matchId: match.id, now: signupNow })

  const cleared = await recordBagTaker(testDb, {
    actorId: admin, matchId: match.id, memberId: null, now: match.kickoffAt,
  })
  expect(cleared).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await testDb.select().from(bagDuties)).toHaveLength(0)
})

it('reports the recorded taker as the current bag holder', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-23', ana, beto)
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect(await getBagHolder(testDb, { before: next.kickoffAt }))
    .toEqual({ memberId: beto, name: 'Beto', nickname: null })
})

it('falls back to the assignee when the earlier week was never recorded', async () => {
  const [ana] = await makeMembers('Ana')
  await setDuty('2027-03-23', ana, null)
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect((await getBagHolder(testDb, { before: next.kickoffAt }))?.memberId).toBe(ana)
})

it('skips a week recorded as no one and keeps the older taker', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-16', beto, null)
  const none = await createMatchForDate(testDb, '2027-03-23')
  await testDb.insert(bagDuties).values({
    matchId: none.id, assignedMemberId: ana, assignedAt: none.kickoffAt,
    recordedBy: ana, recordedAt: none.kickoffAt,
  })
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect((await getBagHolder(testDb, { before: next.kickoffAt }))?.memberId).toBe(beto)
})

it('skips cancelled matches', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-16', beto, null)
  await setDuty('2027-03-23', ana, null, true)
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect((await getBagHolder(testDb, { before: next.kickoffAt }))?.memberId).toBe(beto)
})

it('ignores the viewing match and later matches', async () => {
  const [ana] = await makeMembers('Ana')
  const current = await createMatchForDate(testDb, '2027-03-30')
  await setDuty('2027-03-30', ana, null)
  await setDuty('2027-04-06', ana, null)
  expect(await getBagHolder(testDb, { before: current.kickoffAt })).toBeNull()
})

it('has no holder before the first duty', async () => {
  const first = await createMatchForDate(testDb, '2027-03-30')
  expect(await getBagHolder(testDb, { before: first.kickoffAt })).toBeNull()
})
