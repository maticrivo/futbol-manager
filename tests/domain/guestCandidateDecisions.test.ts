import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { auditLog, entries, guestCandidates, matches, users } from '@/db/schema'
import { confirmedCount } from '@/domain/entries'
import { approveGuestCandidate, proposeGuestCandidate, rejectGuestCandidate } from '@/domain/guestCandidates'
import { createMatchForDate, deleteMatch } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { resetDb, testDb } from '../db'

const signupOpen = new Date('2027-03-26T06:00:00Z')
const guestOpen = new Date('2027-03-29T11:00:00Z')
const afterLock = new Date('2027-03-30T11:01:00Z')
beforeEach(resetDb)

async function setup() {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: boss } = await createMember(testDb, { name: 'Boss', role: 'admin' })
  const proposed = await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen,
  })
  if (!proposed.ok) throw new Error(proposed.code)
  return { match, ana, boss, candidate: proposed.value }
}

async function fillRoster(matchId: number) {
  const players = await testDb.insert(users).values(
    Array.from({ length: 14 }, (_, i) => ({ name: `P${i}`, status: 'active' as const })),
  ).returning()
  await testDb.insert(entries).values(players.map(p => ({
    matchId, memberId: p.id, kind: 'member' as const, status: 'confirmed' as const,
  })))
}

it('gates approval at the guest phase and rejects non-admins', async () => {
  const { match, boss, ana, candidate } = await setup()
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: signupOpen, reason: '' }))
    .toEqual({ ok: false, code: 'GUEST_PHASE_CLOSED' })
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: ana.id, now: guestOpen, reason: '' }))
    .toEqual({ ok: false, code: 'FORBIDDEN' })
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
  expect(await rejectGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})

it('approves onto the roster with a free spot and audits the decision', async () => {
  const { match, boss, ana, candidate } = await setup()
  // A pre-lock approval does not ask for a reason, so any supplied value is dropped.
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '  crafted  ' }))
    .toMatchObject({
      ok: true,
      value: {
        candidate: { status: 'approved', entryId: expect.any(Number), decidedBy: boss.id },
        entry: { kind: 'guest', status: 'confirmed', guestName: 'Dani', hostMemberId: ana.id, memberId: null },
      },
    })
  expect(await confirmedCount(testDb, match.id)).toBe(1)
  const [audit] = await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_candidate.approve'))
  expect(audit).toMatchObject({ actorId: boss.id, entity: 'guest_candidate', entityId: String(candidate.id) })
  expect(audit.detail).toMatchObject({ reason: '' })
})

it('queues the guest when the roster is full and is one-shot', async () => {
  const { match, boss, candidate } = await setup()
  await fillRoster(match.id)
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toMatchObject({ ok: true, value: { entry: { status: 'queued' } } })
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })
  expect(await testDb.select().from(entries).where(eq(entries.kind, 'guest'))).toHaveLength(1)
})

it('requires a reason after lock and allows an over-capacity override', async () => {
  const { match, boss, candidate } = await setup()
  await fillRoster(match.id)
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: afterLock, reason: ' ' }))
    .toEqual({ ok: false, code: 'INVALID_REASON' })
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: afterLock, reason: 'Late add' }))
    .toMatchObject({ ok: true, value: { entry: { status: 'confirmed' } } })
})

it('rejects before the guest phase and never creates an entry', async () => {
  const { boss, candidate } = await setup()
  expect(await rejectGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: signupOpen }))
    .toMatchObject({ ok: true, value: { status: 'rejected', decidedBy: boss.id } })
  expect(await testDb.select().from(entries)).toEqual([])
  expect(await rejectGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: signupOpen }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_candidate.reject')))
    .toHaveLength(1)
})

it('lets only one concurrent approval win', async () => {
  const { boss, candidate } = await setup()
  const results = await Promise.all([
    approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }),
    approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }),
  ])
  expect(results.filter(r => r.ok)).toHaveLength(1)
  expect(results.filter(r => !r.ok)).toEqual([{ ok: false, code: 'CANDIDATE_NOT_PENDING' }])
  expect(await testDb.select().from(entries).where(eq(entries.kind, 'guest'))).toHaveLength(1)
})

it('deletes a match with pending and approved candidates', async () => {
  const { match, ana, boss, candidate } = await setup()
  await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' })
  await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Eli', now: signupOpen,
  })
  expect(await deleteMatch(testDb, { actorId: boss.id, matchId: match.id, now: guestOpen }))
    .toMatchObject({ ok: true })
  expect(await testDb.select().from(guestCandidates)).toEqual([])
  expect(await testDb.select().from(entries)).toEqual([])
})
