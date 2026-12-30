import { eq } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { revalidatePath } from 'next/cache'
import {
  adminAddEntryAction,
  adminRemoveEntryAction,
  cancelMatchAction,
  drawBagDutyAction,
  openSignupsNowAction,
  recordGuestPaymentAction,
  refundGuestPaymentAction,
  recordBagDutyAction,
  restoreChargeAction,
  setAttendanceAction,
  updateMatchAction,
  waiveChargeAction,
} from '@/app/actions/admin'
import { bagDuties, charges, entries, guestPayments, matches, notificationLog } from '@/db/schema'
import { ensureBagDuty } from '@/domain/bag'
import { signup } from '@/domain/entries'
import { lockMatch } from '@/domain/lock'
import { createMember } from '@/domain/members'
import { createMatchForDate, getMatch } from '@/domain/matches'
import { savePushSubscription, notifyBagDuty } from '@/domain/notifications'
import { joinQueue } from '@/domain/queue'
import { requireAdmin } from '@/lib/auth'
import { defaultTransport } from '@/lib/push'
import { resetDb, testDb, insertGuest } from '../db'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'admin.example', 'x-forwarded-proto': 'https' })),
}))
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

it('updateMatchAction stores and clears the bag draw override', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('bagDrawAt', '2027-03-29T12:00')
  expect(await updateMatchAction(null, form)).toEqual({ ok: true })
  expect((await getMatch(testDb, match.id))?.bagDrawAt?.toISOString()).toBe('2027-03-29T09:00:00.000Z')

  const clear = new FormData()
  clear.set('matchId', String(match.id))
  clear.set('bagDrawAt', '')
  expect(await updateMatchAction(null, clear)).toEqual({ ok: true })
  expect((await getMatch(testDb, match.id))?.bagDrawAt).toBeNull()
})

it('updateMatchAction freezes money fields after lock and returns the code', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  await lockMatch(testDb, match.id, new Date('2027-03-30T11:00:00Z'))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('costShekels', '40')
  expect(await updateMatchAction(null, form)).toEqual({ ok: false, code: 'MONEY_FIELDS_FROZEN' })
  expect(revalidatePath).not.toHaveBeenCalled()
})

it('openSignupsNowAction calls openSignupsNow and revalidates paths', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))

  const res = await openSignupsNowAction(null, form)
  expect(res).toEqual({ ok: true })

  const updated = await getMatch(testDb, match.id)
  expect(updated?.signupOpensAt).toBeDefined()
  expect(revalidatePath).toHaveBeenCalledWith('/')
  expect(revalidatePath).toHaveBeenCalledWith('/admin')
  expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
})

it('openSignupsNowAction rejects missing matchId or non-scheduled match', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const missingForm = new FormData()
  expect(await openSignupsNowAction(null, missingForm)).toEqual({ ok: false, code: 'NOT_FOUND' })

  const playedForm = new FormData()
  playedForm.set('matchId', String(match.id))
  expect(await openSignupsNowAction(null, playedForm)).toEqual({ ok: false, code: 'MATCH_FINISHED' })
})

it('adminAddEntryAction adds without a reason pre-lock and requires one when locked', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const player = (await createMember(testDb, { name: 'A' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const preLock = new FormData()
  preLock.set('matchId', String(match.id))
  preLock.set('memberId', String(player.id))
  preLock.set('reason', '')
  expect(await adminAddEntryAction(null, preLock)).toEqual({ ok: true })

  await lockMatch(testDb, match.id, new Date('2027-03-30T11:00:00Z'))
  const player2 = (await createMember(testDb, { name: 'B' })).member
  const noReason = new FormData()
  noReason.set('matchId', String(match.id))
  noReason.set('memberId', String(player2.id))
  noReason.set('reason', '')
  expect(await adminAddEntryAction(null, noReason)).toEqual({ ok: false, code: 'INVALID_REASON' })

  const withReason = new FormData()
  withReason.set('matchId', String(match.id))
  withReason.set('memberId', String(player2.id))
  withReason.set('reason', 'replacement')
  expect(await adminAddEntryAction(null, withReason)).toEqual({ ok: true })
})

it('adminRemoveEntryAction removes and waives a locked charge', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const player = (await createMember(testDb, { name: 'A' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  const signed = await signup(testDb, { memberId: player.id, matchId: match.id, now: new Date('2027-03-27T10:00:00Z') })
  if (!signed.ok) throw new Error(signed.code)
  await lockMatch(testDb, match.id, new Date('2027-03-30T11:00:00Z'))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('entryId', String(signed.value.id))
  form.set('reason', 'dropped')
  expect(await adminRemoveEntryAction(null, form)).toEqual({ ok: true })

  const [charge] = await testDb.select().from(charges).where(eq(charges.memberId, player.id))
  expect(charge).toMatchObject({ status: 'waived', waiveReason: 'dropped' })
})

it('waiveChargeAction then restoreChargeAction', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const player = (await createMember(testDb, { name: 'A' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  await signup(testDb, { memberId: player.id, matchId: match.id, now: new Date('2027-03-27T10:00:00Z') })
  await lockMatch(testDb, match.id, new Date('2027-03-30T11:00:00Z'))
  const [charge] = await testDb.select().from(charges).where(eq(charges.memberId, player.id))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const waive = new FormData()
  waive.set('matchId', String(match.id))
  waive.set('chargeId', String(charge.id))
  waive.set('reason', 'sub')
  expect(await waiveChargeAction(null, waive)).toEqual({ ok: true })

  const restore = new FormData()
  restore.set('matchId', String(match.id))
  restore.set('chargeId', String(charge.id))
  expect(await restoreChargeAction(null, restore)).toEqual({ ok: true })

  const [after] = await testDb.select().from(charges).where(eq(charges.id, charge.id))
  expect(after).toMatchObject({ status: 'charged', waivedBy: null, waiveReason: null })
})

it('setAttendanceAction marks present and absent', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const player = (await createMember(testDb, { name: 'A' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  const signed = await signup(testDb, { memberId: player.id, matchId: match.id, now: new Date('2027-03-27T10:00:00Z') })
  if (!signed.ok) throw new Error(signed.code)
  await lockMatch(testDb, match.id, new Date('2027-03-30T11:00:00Z'))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const present = new FormData()
  present.set('matchId', String(match.id))
  present.set('entryId', String(signed.value.id))
  present.set('attended', 'present')
  expect(await setAttendanceAction(null, present)).toEqual({ ok: true })

  const absent = new FormData()
  absent.set('matchId', String(match.id))
  absent.set('entryId', String(signed.value.id))
  absent.set('attended', 'absent')
  expect(await setAttendanceAction(null, absent)).toEqual({ ok: true })

  const [entry] = await testDb.select().from(entries).where(eq(entries.id, signed.value.id))
  expect(entry).toMatchObject({ attended: false })
})

it('recordGuestPaymentAction then refundGuestPaymentAction', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const host = (await createMember(testDb, { name: 'Host' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  const guest = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: 'Guest', now: new Date('2027-03-29T12:00:00Z') })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const record = new FormData()
  record.set('matchId', String(match.id))
  record.set('entryId', String(guest.id))
  record.set('amountShekels', '35.5')
  record.set('note', 'cash')
  expect(await recordGuestPaymentAction(null, record)).toEqual({ ok: true })

  const [payment] = await testDb.select().from(guestPayments).where(eq(guestPayments.entryId, guest.id))
  expect(payment).toMatchObject({ kind: 'payment', amountAgorot: 3550 })
  expect(revalidatePath).toHaveBeenCalledWith('/admin/money')
  expect(revalidatePath).toHaveBeenCalledWith('/bill')

  vi.mocked(revalidatePath).mockClear()
  const refund = new FormData()
  refund.set('matchId', String(match.id))
  refund.set('guestPaymentId', String(payment.id))
  expect(await refundGuestPaymentAction(null, refund)).toEqual({ ok: true })
  expect(revalidatePath).toHaveBeenCalledWith('/admin/money')
  expect(revalidatePath).toHaveBeenCalledWith('/bill')

  const rows = await testDb.select().from(guestPayments).where(eq(guestPayments.entryId, guest.id))
  expect(rows).toHaveLength(2)
  expect(rows[1]).toMatchObject({ kind: 'refund', amountAgorot: -3550, refundOfId: payment.id })
})

it('cancelMatchAction cancels with a reason', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('reason', 'weather')
  expect(await cancelMatchAction(null, form)).toEqual({ ok: true })
  expect(await getMatch(testDb, match.id)).toMatchObject({ status: 'cancelled' })
  expect(revalidatePath).toHaveBeenCalledWith('/admin/money')
  expect(revalidatePath).toHaveBeenCalledWith('/bill')
})

it('cancelMatchAction on a played match returns MATCH_FINISHED', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('reason', 'weather')
  expect(await cancelMatchAction(null, form)).toEqual({ ok: false, code: 'MATCH_FINISHED' })
  expect(revalidatePath).not.toHaveBeenCalled()
})

it('rejects a non-admin without mutating', async () => {
  const redirectError = new Error('NEXT_REDIRECT')
  vi.mocked(requireAdmin).mockRejectedValueOnce(redirectError)
  const form = new FormData()
  form.set('matchId', '1')
  form.set('reason', 'x')
  await expect(cancelMatchAction(null, form)).rejects.toThrow('NEXT_REDIRECT')
  expect(await testDb.select().from(matches)).toEqual([])
})

it('rejects an entry from another match before any mutation', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const player = (await createMember(testDb, { name: 'A' })).member
  const m1 = await createMatchForDate(testDb, '2027-03-30')
  const m2 = await createMatchForDate(testDb, '2027-04-06')
  const signed = await signup(testDb, { memberId: player.id, matchId: m1.id, now: new Date('2027-03-27T10:00:00Z') })
  if (!signed.ok) throw new Error(signed.code)
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(m2.id))
  form.set('entryId', String(signed.value.id))
  form.set('reason', 'x')
  expect(await adminRemoveEntryAction(null, form)).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(revalidatePath).not.toHaveBeenCalled()
  expect((await testDb.select().from(entries).where(eq(entries.id, signed.value.id)))[0].status).toBe('confirmed')
})

it('draws on demand, pushes once and stays quiet on the scheduled path', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  for (const name of ['Ana', 'Beto']) {
    const { member } = await createMember(testDb, { name })
    await savePushSubscription(testDb, { memberId: member.id, endpoint: `https://push/${member.id}`, p256dh: 'k', auth: 'a' })
    const signed = await signup(testDb, { memberId: member.id, matchId: match.id, now: match.signupOpensAt })
    if (!signed.ok) throw new Error(signed.code)
  }
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  expect(await drawBagDutyAction(null, form)).toEqual({ ok: true })

  const [duty] = await testDb.select().from(bagDuties)
  expect(duty.matchId).toBe(match.id)
  expect(defaultTransport).toHaveBeenCalledTimes(2)
  expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)

  // The scheduled path claims the same event key, so nothing is pushed twice.
  expect(await notifyBagDuty(testDb, { match, duty, transport: defaultTransport, now: new Date() })).toBe(0)
  expect(defaultTransport).toHaveBeenCalledTimes(2)

  const again = new FormData()
  again.set('matchId', String(match.id))
  expect(await drawBagDutyAction(null, again)).toEqual({ ok: false, code: 'ALREADY_DRAWN' })
})

it('revalidates the dashboard, admin and match pages on success', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('venue', 'Park')
  expect(await updateMatchAction(null, form)).toEqual({ ok: true })
  expect(revalidatePath).toHaveBeenCalledWith('/')
  expect(revalidatePath).toHaveBeenCalledWith('/admin')
  expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
})

it('pushes the freed spot immediately after an admin removal', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const holder = (await createMember(testDb, { name: 'Holder' })).member
  const waiter = (await createMember(testDb, { name: 'Waiter' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ capacity: 1 }).where(eq(matches.id, match.id))
  await savePushSubscription(testDb, { memberId: waiter.id, endpoint: 'https://push/waiter', p256dh: 'k', auth: 'a' })
  const signed = await signup(testDb, { memberId: holder.id, matchId: match.id, now: match.signupOpensAt })
  if (!signed.ok) throw new Error(signed.code)
  const queued = await joinQueue(testDb, { memberId: waiter.id, matchId: match.id, now: match.signupOpensAt })
  if (!queued.ok) throw new Error(queued.code)

  vi.mocked(requireAdmin).mockResolvedValue(admin)
  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('entryId', String(signed.value.id))
  form.set('reason', 'dropped')

  expect(await adminRemoveEntryAction(null, form)).toEqual({ ok: true })
  expect(defaultTransport).toHaveBeenCalledTimes(1)
  expect(defaultTransport).toHaveBeenCalledWith(
    expect.objectContaining({ memberId: waiter.id }),
    expect.objectContaining({ title: 'A spot opened up' }),
  )
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: waiter.id, eventKey: expect.stringMatching(new RegExp(`^queue_offer:${queued.value.id}:`)) },
  ])
})

it('recordBagDutyAction saves the actual taker', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2026-11-24') // kickoff already in the past
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  await signup(testDb, { memberId: ana.id, matchId: match.id, now: new Date('2026-11-21T10:00:00Z') })
  await ensureBagDuty(testDb, { matchId: match.id, now: new Date('2026-11-24T17:00:00Z') })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('memberId', ana.id)
  expect(await recordBagDutyAction(null, form)).toEqual({ ok: true })
  expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
})
