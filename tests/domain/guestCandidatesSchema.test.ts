import { beforeEach, expect, it } from 'vitest'
import { guestCandidates } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { resetDb, testDb } from '../db'

beforeEach(resetDb)

it('stores a pending candidate', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  const [candidate] = await testDb.insert(guestCandidates).values({
    matchId: match.id, proposerMemberId: member.id, guestName: 'Dani',
  }).returning()

  expect(candidate).toMatchObject({
    status: 'pending', entryId: null, decidedBy: null, decidedAt: null,
  })
})
