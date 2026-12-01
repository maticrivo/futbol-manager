import { eq } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { revalidatePath } from 'next/cache'
import { clearDeclineAction, declineAction, removeGuestAction, signupAction, withdrawAction } from '@/app/actions/match'
import { addGuest, signup } from '@/domain/entries'
import { createMatchForDate, getMatch } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { savePushSubscription } from '@/domain/notifications'
import { joinQueue } from '@/domain/queue'
import { responseOf } from '@/domain/responses'
import { requireMember } from '@/lib/auth'
import { defaultTransport } from '@/lib/push'
import { entries, matches, notificationLog } from '@/db/schema'
import { resetDb, testDb } from '../db'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireMember: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
vi.mock('@/lib/push', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/push')>()
  return { ...actual, defaultTransport: vi.fn().mockResolvedValue({ statusCode: 201 }) }
})

beforeEach(async () => {
  vi.clearAllMocks()
  await resetDb()
})

function form(matchId: number, entryId?: number) {
  const data = new FormData()
  data.set('matchId', String(matchId))
  if (entryId !== undefined) data.set('entryId', String(entryId))
  return data
}

it('persists a crossed lock and revalidates even though signup fails', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(match.lockAt)
    expect(await signupAction(null, form(match.id))).toEqual({ ok: false, code: 'MATCH_LOCKED' })
    expect((await getMatch(testDb, match.id))?.status).toBe('locked')
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/')
  } finally {
    vi.useRealTimers()
  }
})

it('does not revalidate malformed or mismatched IDs', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const other = await createMatchForDate(testDb, '2027-04-06')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  const result = await signup(testDb, { matchId: match.id, memberId: member.id, now: match.signupOpensAt })
  if (!result.ok) throw new Error(`Fixture signup failed: ${result.code}`)

  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(other.lockAt)
    const notFound = { ok: false, code: 'NOT_FOUND' }
    expect(await signupAction(null, form(0))).toEqual(notFound)
    expect(await withdrawAction(null, form(match.id))).toEqual(notFound)
    expect(await withdrawAction(null, form(other.id, result.value.id))).toEqual(notFound)
    expect((await getMatch(testDb, match.id))?.status).toBe('scheduled')
    expect((await getMatch(testDb, other.id))?.status).toBe('scheduled')
    expect(revalidatePath).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('records No voy and Not sure yet for the signed-in member and revalidates', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  const myResponse = async () => {
    const [row] = await testDb.select({ status: entries.status }).from(entries).where(eq(entries.memberId, member.id))
    return responseOf(row?.status ?? null)
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(match.signupOpensAt)
    expect(await declineAction(null, form(match.id))).toEqual({ ok: true })
    expect(await myResponse()).toBe('not_going')
    expect(await clearDeclineAction(null, form(match.id))).toEqual({ ok: true })
    expect(await myResponse()).toBe('unanswered')
    expect(revalidatePath).toHaveBeenCalledTimes(2)
    expect(revalidatePath).toHaveBeenCalledWith('/')
  } finally {
    vi.useRealTimers()
  }
})

it('persists a crossed lock and revalidates even though answering fails', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(match.lockAt)
    expect(await declineAction(null, form(match.id))).toEqual({ ok: false, code: 'MATCH_LOCKED' })
    expect(await clearDeclineAction(null, form(match.id))).toEqual({ ok: false, code: 'MATCH_LOCKED' })
    expect((await getMatch(testDb, match.id))?.status).toBe('locked')
    expect(revalidatePath).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('does not answer or revalidate for a malformed match ID', async () => {
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  expect(await declineAction(null, form(0))).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await clearDeclineAction(null, form(0))).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(revalidatePath).not.toHaveBeenCalled()
})

it('pushes a freed spot as soon as the withdrawal commits', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ capacity: 1 }).where(eq(matches.id, match.id))
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  const { member: waiter } = await createMember(testDb, { name: 'Waiter' })
  await savePushSubscription(testDb, { memberId: waiter.id, endpoint: 'https://push/waiter', p256dh: 'k', auth: 'a' })
  const signed = await signup(testDb, { memberId: holder.id, matchId: match.id, now: match.signupOpensAt })
  if (!signed.ok) throw new Error(signed.code)
  const queued = await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: match.signupOpensAt })
  if (!queued.ok) throw new Error(queued.code)

  vi.mocked(requireMember).mockResolvedValue(holder)
  const actionTime = new Date(match.signupOpensAt.getTime() + 60_000)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(actionTime)
    expect(await withdrawAction(null, form(match.id, signed.value.id))).toEqual({ ok: true })
  } finally {
    vi.useRealTimers()
  }

  expect(defaultTransport).toHaveBeenCalledTimes(1)
  expect(defaultTransport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: waiter.id }),
    expect.objectContaining({ title: 'A spot opened up' }),
  )
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: waiter.id, eventKey: `queue_offer:${queued.value.id}:${actionTime.getTime()}` },
  ])
})

it('keeps the withdrawal successful when the offer push rejects', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ capacity: 1 }).where(eq(matches.id, match.id))
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  const { member: waiter } = await createMember(testDb, { name: 'Waiter' })
  await savePushSubscription(testDb, { memberId: waiter.id, endpoint: 'https://push/waiter', p256dh: 'k', auth: 'a' })
  const signed = await signup(testDb, { memberId: holder.id, matchId: match.id, now: match.signupOpensAt })
  if (!signed.ok) throw new Error(signed.code)
  expect((await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: match.signupOpensAt })).ok).toBe(true)

  vi.mocked(requireMember).mockResolvedValue(holder)
  vi.mocked(defaultTransport).mockRejectedValueOnce(new Error('push down'))
  const actionTime = new Date(match.signupOpensAt.getTime() + 60_000)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(actionTime)
    expect(await withdrawAction(null, form(match.id, signed.value.id))).toEqual({ ok: true })
  } finally {
    vi.useRealTimers()
  }
  expect(defaultTransport).toHaveBeenCalledTimes(1)
})

it('pushes a freed spot when a member answers No voy', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ capacity: 1 }).where(eq(matches.id, match.id))
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  const { member: waiter } = await createMember(testDb, { name: 'Waiter' })
  await savePushSubscription(testDb, { memberId: waiter.id, endpoint: 'https://push/waiter', p256dh: 'k', auth: 'a' })
  expect((await signup(testDb, { memberId: holder.id, matchId: match.id, now: match.signupOpensAt })).ok).toBe(true)
  const queued = await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: match.signupOpensAt })
  if (!queued.ok) throw new Error(queued.code)

  vi.mocked(requireMember).mockResolvedValue(holder)
  const actionTime = new Date(match.signupOpensAt.getTime() + 60_000)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(actionTime)
    expect(await declineAction(null, form(match.id))).toEqual({ ok: true })
  } finally {
    vi.useRealTimers()
  }

  expect(defaultTransport).toHaveBeenCalledTimes(1)
  expect(defaultTransport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: waiter.id }),
    expect.objectContaining({ title: 'A spot opened up' }),
  )
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: waiter.id, eventKey: `queue_offer:${queued.value.id}:${actionTime.getTime()}` },
  ])
})

it('pushes a freed spot when a host removes a guest who holds one', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ capacity: 2 }).where(eq(matches.id, match.id))
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  const { member: waiter } = await createMember(testDb, { name: 'Waiter' })
  await savePushSubscription(testDb, { memberId: waiter.id, endpoint: 'https://push/waiter', p256dh: 'k', auth: 'a' })
  expect((await signup(testDb, { memberId: holder.id, matchId: match.id, now: match.signupOpensAt })).ok).toBe(true)
  const guest = await addGuest(testDb, {
    hostMemberId: holder.id, matchId: match.id, name: 'Dani', now: match.guestPhaseAt,
  })
  if (!guest.ok) throw new Error(guest.code)
  const queued = await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: match.guestPhaseAt })
  if (!queued.ok) throw new Error(queued.code)

  vi.mocked(requireMember).mockResolvedValue(holder)
  const actionTime = new Date(match.guestPhaseAt.getTime() + 60_000)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(actionTime)
    expect(await removeGuestAction(null, form(match.id, guest.value.id))).toEqual({ ok: true })
  } finally {
    vi.useRealTimers()
  }

  expect(defaultTransport).toHaveBeenCalledTimes(1)
  expect(defaultTransport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: waiter.id }),
    expect.objectContaining({ title: 'A spot opened up' }),
  )
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: waiter.id, eventKey: `queue_offer:${queued.value.id}:${actionTime.getTime()}` },
  ])
})
