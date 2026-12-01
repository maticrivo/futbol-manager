import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { entries, guestCandidates, matches } from '@/db/schema'
import { confirmedCount } from '@/domain/entries'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import {
  listGuestCandidates, listMyGuestCandidates, proposeGuestCandidate, withdrawGuestCandidate,
} from '@/domain/guestCandidates'
import { resetDb, testDb } from '../db'

const signupOpen = new Date('2027-03-26T06:00:00Z')
const lockAt = new Date('2027-03-30T11:00:00Z')
beforeEach(resetDb)

async function setup() {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: ben } = await createMember(testDb, { name: 'Ben' })
  return { match, ana, ben }
}

it('opens proposals with signup and closes them at lock', async () => {
  const { match, ana } = await setup()
  const input = { proposerMemberId: ana.id, matchId: match.id, name: 'Dani' }
  expect(await proposeGuestCandidate(testDb, { ...input, now: new Date('2027-03-26T05:59:00Z') }))
    .toEqual({ ok: false, code: 'NOT_OPEN' })
  expect(await proposeGuestCandidate(testDb, { ...input, name: ' Dani ', now: signupOpen }))
    .toMatchObject({ ok: true, value: { guestName: 'Dani', status: 'pending', proposerMemberId: ana.id } })
  expect(await proposeGuestCandidate(testDb, { ...input, now: lockAt }))
    .toEqual({ ok: false, code: 'MATCH_LOCKED' })
  expect(await confirmedCount(testDb, match.id)).toBe(0)
  expect(await testDb.select().from(entries)).toEqual([])
})

it('rejects blank and over-long names but allows duplicate names', async () => {
  const { match, ana } = await setup()
  const input = { proposerMemberId: ana.id, matchId: match.id, now: signupOpen }
  expect(await proposeGuestCandidate(testDb, { ...input, name: ' \t ' }))
    .toEqual({ ok: false, code: 'INVALID_NAME' })
  expect(await proposeGuestCandidate(testDb, { ...input, name: 'x'.repeat(121) }))
    .toEqual({ ok: false, code: 'INVALID_NAME' })
  expect((await proposeGuestCandidate(testDb, { ...input, name: 'Dani' })).ok).toBe(true)
  expect((await proposeGuestCandidate(testDb, { ...input, name: 'Dani' })).ok).toBe(true)
})

it('keeps candidates private and lists them in arrival order', async () => {
  const { match, ana, ben } = await setup()
  const make = (id: string, name: string) => proposeGuestCandidate(testDb, {
    proposerMemberId: id, matchId: match.id, name, now: signupOpen,
  })
  await make(ana.id, 'Dani')
  await make(ben.id, 'Eli')
  await make(ana.id, 'Noa')

  const mine = await listMyGuestCandidates(testDb, { matchId: match.id, memberId: ana.id })
  expect(mine.map(c => c.guestName)).toEqual(['Dani', 'Noa'])
  expect(mine.every(c => c.proposerMemberId === ana.id)).toBe(true)

  const all = await listGuestCandidates(testDb, match.id)
  expect(all.map(c => [c.guestName, c.proposerName]))
    .toEqual([['Dani', 'Ana'], ['Eli', 'Ben'], ['Noa', 'Ana']])
})

it('lets only the proposer withdraw a pending candidate, even after lock', async () => {
  const { match, ana, ben } = await setup()
  const made = await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen,
  })
  if (!made.ok) throw new Error(made.code)
  const id = made.value.id
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ben.id, now: signupOpen }))
    .toEqual({ ok: false, code: 'NOT_OWNER' })
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ana.id, now: lockAt }))
    .toMatchObject({ ok: true, value: { status: 'withdrawn' } })
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ana.id, now: lockAt }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })
  await testDb.update(guestCandidates).set({ status: 'approved' }).where(eq(guestCandidates.id, id))
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ana.id, now: lockAt }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })

  const another = await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Eli', now: signupOpen,
  })
  if (!another.ok) throw new Error(another.code)
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await withdrawGuestCandidate(testDb, { candidateId: another.value.id, actorMemberId: ana.id, now: lockAt }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})

it('refuses proposals for cancelled and played matches', async () => {
  const { match, ana } = await setup()
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, match.id))
  expect(await proposeGuestCandidate(testDb, { proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen }))
    .toEqual({ ok: false, code: 'MATCH_CANCELLED' })
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await proposeGuestCandidate(testDb, { proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})
