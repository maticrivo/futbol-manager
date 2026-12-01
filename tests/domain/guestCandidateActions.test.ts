import { beforeEach, expect, it, vi } from 'vitest'
import { revalidatePath } from 'next/cache'
import {
  approveGuestCandidateAction, proposeGuestCandidateAction,
  rejectGuestCandidateAction, withdrawGuestCandidateAction,
} from '@/app/actions/guestCandidates'
import { guestCandidates } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { savePushSubscription } from '@/domain/notifications'
import { requireAdmin, requireMember } from '@/lib/auth'
import { defaultTransport } from '@/lib/push'
import { resetDb, testDb } from '../db'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireMember: vi.fn(), requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
vi.mock('@/lib/push', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/push')>()
  return { ...actual, defaultTransport: vi.fn().mockResolvedValue({ statusCode: 201 }) }
})

const signupOpen = new Date('2027-03-26T06:00:00Z')
const guestOpen = new Date('2027-03-29T11:00:00Z')
beforeEach(async () => { vi.clearAllMocks(); await resetDb() })

function form(matchId: number, fields: Record<string, string> = {}) {
  const data = new FormData()
  data.set('matchId', String(matchId))
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

it('proposes for the signed-in member and revalidates home', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(signupOpen)
    expect(await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' })))
      .toEqual({ ok: true })
    expect((await testDb.select().from(guestCandidates))[0])
      .toMatchObject({ proposerMemberId: member.id, guestName: 'Dani', status: 'pending' })
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/')
  } finally {
    vi.useRealTimers()
  }
})

it('does not revalidate a rejected proposal or a mismatched candidate', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2027-03-26T05:59:00Z'))
    expect(await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' })))
      .toEqual({ ok: false, code: 'NOT_OPEN' })
    expect(await withdrawGuestCandidateAction(null, form(match.id, { candidateId: '999' })))
      .toEqual({ ok: false, code: 'NOT_FOUND' })
    expect(revalidatePath).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('approves as an admin, notifies and revalidates the match', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: boss } = await createMember(testDb, { name: 'Boss', role: 'admin' })
  await savePushSubscription(testDb, {
    memberId: ana.id, endpoint: 'https://push/ana', p256dh: 'k', auth: 'a',
  })
  vi.mocked(requireMember).mockResolvedValue(ana)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(signupOpen)
    await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' }))
    const [candidate] = await testDb.select().from(guestCandidates)
    vi.mocked(requireAdmin).mockResolvedValue(boss)
    vi.setSystemTime(guestOpen)
    expect(await approveGuestCandidateAction(null, form(match.id, { candidateId: String(candidate.id) })))
      .toEqual({ ok: true })
    expect(defaultTransport).toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith('/')
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
  } finally {
    vi.useRealTimers()
  }
})

it('withdraws as the owner and rejects before the guest phase', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: boss } = await createMember(testDb, { name: 'Boss', role: 'admin' })
  vi.mocked(requireMember).mockResolvedValue(ana)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(signupOpen)
    await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' }))
    const [first] = await testDb.select().from(guestCandidates)
    expect(await withdrawGuestCandidateAction(null, form(match.id, { candidateId: String(first.id) })))
      .toEqual({ ok: true })
    expect(revalidatePath).toHaveBeenCalledWith('/')

    await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Eli' }))
    const [, second] = await testDb.select().from(guestCandidates)
    vi.mocked(requireAdmin).mockResolvedValue(boss)
    expect(await rejectGuestCandidateAction(null, form(match.id, { candidateId: String(second.id) })))
      .toEqual({ ok: true })
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
  } finally {
    vi.useRealTimers()
  }
})
