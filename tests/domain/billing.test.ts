import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { auditLog, charges, entries, guestPayments, matches, users, paymentAllocations, payments, settings } from '@/db/schema'
import {
  cancelMatch, listMonthlyGuestEntries, listPreviousMonthBalances, memberBalance, memberBill, monthSummary, recordGuestPayment, recordPayment, refundGuestPayment, setMonthlyExpense,
} from '@/domain/billing'
import { lockMatch } from '@/domain/lock'
import { createMatchForDate } from '@/domain/matches'
import type { Result } from '@/lib/result'
import { testDb, resetDb } from '../db'

const now = new Date('2027-03-30T11:00:00Z')
beforeEach(resetDb)

async function setupMember() {
  const [admin, member] = await testDb.insert(users)
    .values([{ name: 'Admin', role: 'admin' }, { name: 'Member' }]).returning()
  return { adminId: admin.id, memberId: member.id }
}

async function addCharge(memberId: string, month: string, amountAgorot: number, day = '12') {
  const match = await createMatchForDate(testDb, `${month}-${day}`)
  await testDb.insert(charges).values({ matchId: match.id, memberId, billingMonth: month, amountAgorot })
  return match
}

function valueOf<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.code)
  return result.value
}

function allocationsFor(paymentId: number) {
  return testDb.select({ billingMonth: paymentAllocations.billingMonth, amountAgorot: paymentAllocations.amountAgorot })
    .from(paymentAllocations).where(eq(paymentAllocations.paymentId, paymentId)).orderBy(paymentAllocations.id)
}

it('allocates oldest debt first and splits across months', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2027-01', 3500)
  await addCharge(memberId, '2027-02', 7000)

  const p = await recordPayment(testDb, { actorId: adminId, memberId, amountAgorot: 5000, paidAt: now, method: 'paybox' })
  expect(p.ok).toBe(true)
  expect(await allocationsFor(valueOf(p).id)).toEqual([{ billingMonth: '2027-01', amountAgorot: 3500 }, { billingMonth: '2027-02', amountAgorot: 1500 }])
  expect((await memberBalance(testDb, memberId)).balanceAgorot).toBe(5500)
})

it('leaves an overpayment as credit and never allocates more than the debt', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2027-02', 7000)
  await recordPayment(testDb, { actorId: adminId, memberId, amountAgorot: 10000, paidAt: now, method: 'cash' })
  expect((await memberBalance(testDb, memberId)).balanceAgorot).toBe(-3000)
  expect((await monthSummary(testDb, '2027-02')).memberCollectedAgorot).toBe(7000)
})

it('honours a target month before older debt', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2027-01', 3500)
  await addCharge(memberId, '2027-02', 3500)
  const p = await recordPayment(testDb, { actorId: adminId, memberId, amountAgorot: 3500, paidAt: now, method: 'paybox', targetMonth: '2027-02' })
  expect(await allocationsFor(valueOf(p).id)).toEqual([{ billingMonth: '2027-02', amountAgorot: 3500 }])
})

it('returns a monthly bill with joined payments and due after this month’s allocations', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2027-01', 3500)
  const februaryMatch = await addCharge(memberId, '2027-02', 7000)
  const payment = valueOf(await recordPayment(testDb, {
    actorId: adminId, memberId, amountAgorot: 5000, paidAt: now, method: 'paybox', note: 'split payment',
  }))
  expect(await memberBill(testDb, memberId, '2027-02')).toMatchObject({
    charges: [{
      billingMonth: '2027-02', amountAgorot: 7000, matchDate: '2027-02-12', kickoffAt: februaryMatch.kickoffAt,
    }],
    allocations: [{ billingMonth: '2027-02', amountAgorot: 1500, payment }],
    dueAgorot: 5500,
  })
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'payment.record')))
    .toMatchObject([{ actorId: adminId, entityId: String(payment.id), createdAt: now }])
})

it('caps negative allocations at collected amounts and visits the target before outstanding months', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2027-01', 3500)
  await addCharge(memberId, '2027-02', 7000)
  const input = { actorId: adminId, memberId, paidAt: now, method: 'other' } as const
  await recordPayment(testDb, { ...input, amountAgorot: 5000 })
  await addCharge(memberId, '2027-01', 1000, '19')
  const reversal = valueOf(await recordPayment(testDb, { ...input, amountAgorot: -6000, targetMonth: '2027-02' }))
  expect(await allocationsFor(reversal.id)).toEqual([
    { billingMonth: '2027-02', amountAgorot: -1500 },
    { billingMonth: '2027-01', amountAgorot: -3500 },
  ])
  expect(await memberBalance(testDb, memberId)).toEqual({ chargesAgorot: 11500, paidAgorot: -1000, balanceAgorot: 12500 })
})

it('rejects unauthorized or invalid payments without ledger writes', async () => {
  const { adminId, memberId } = await setupMember()
  const input = { actorId: adminId, memberId, paidAt: now, method: 'cash', amountAgorot: 5000 } as const
  expect(await recordPayment(testDb, { ...input, actorId: memberId })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await recordPayment(testDb, { ...input, memberId: '00000000-0000-4000-8000-000000000000' })).toEqual({ ok: false, code: 'MEMBER_NOT_FOUND' })
  expect(await recordPayment(testDb, { ...input, amountAgorot: 0 })).toEqual({ ok: false, code: 'INVALID_AMOUNT' })
  expect(await recordPayment(testDb, { ...input, amountAgorot: -5000 })).toEqual({ ok: false, code: 'TARGET_MONTH_REQUIRED' })
  expect(await testDb.select().from(payments)).toEqual([])
})

it('serializes allocations by different admins paying the same member', async () => {
  const { adminId, memberId } = await setupMember()
  const [second] = await testDb.insert(users).values({ name: 'Second admin', role: 'admin' }).returning()
  await addCharge(memberId, '2027-02', 7000)
  const input = { memberId, amountAgorot: 5000, paidAt: now, method: 'cash' } as const
  const results = await Promise.all([
    recordPayment(testDb, { ...input, actorId: adminId }),
    recordPayment(testDb, { ...input, actorId: second.id }),
  ])
  expect(results.map(result => valueOf(result).amountAgorot)).toEqual([5000, 5000])
  expect((await monthSummary(testDb, '2027-02')).memberCollectedAgorot).toBe(7000)
  expect((await memberBalance(testDb, memberId)).balanceAgorot).toBe(-3000)
})

async function setupGuest(date = '2027-03-30') {
  const people = await setupMember()
  const match = await createMatchForDate(testDb, date)
  const [guest] = await testDb.insert(entries).values({
    matchId: match.id, guestName: 'Guest', hostMemberId: people.memberId, kind: 'guest',
  }).returning()
  return { ...people, match, entryId: guest.id }
}

it('includes a guest payment in the match’s Jerusalem kickoff month, not the payment month', async () => {
  const { adminId, match, entryId } = await setupGuest('2027-03-01')
  await testDb.update(matches).set({ kickoffAt: new Date('2027-02-28T22:00:00Z') }).where(eq(matches.id, match.id))
  const paidAt = new Date('2027-04-01T00:00:00Z')
  const guestPayment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt }))
  expect((await monthSummary(testDb, '2027-03')).guestCollectedAgorot).toBe(3500)
  expect((await monthSummary(testDb, '2027-02')).guestCollectedAgorot).toBe(0)
  expect((await monthSummary(testDb, '2027-04')).guestCollectedAgorot).toBe(0)
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_payment.record')))
    .toMatchObject([{ entityId: String(guestPayment.id), createdAt: paidAt }])
})

it('records one negative refund and rejects refunding it or its original again', async () => {
  const { adminId, entryId } = await setupGuest()
  const payment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }))
  const refundAt = new Date('2027-04-02T00:00:00Z')
  const input = { actorId: adminId, guestPaymentId: payment.id, now: refundAt, note: 'returned' }
  const refund = valueOf(await refundGuestPayment(testDb, input))
  expect(refund).toMatchObject({
    entryId, kind: 'refund', amountAgorot: -3500, refundOfId: payment.id, paidAt: refundAt, recordedBy: adminId, note: 'returned',
  })
  expect((await monthSummary(testDb, '2027-03')).guestCollectedAgorot).toBe(0)
  expect(await refundGuestPayment(testDb, input)).toEqual({ ok: false, code: 'ALREADY_REFUNDED' })
  expect(await refundGuestPayment(testDb, { ...input, guestPaymentId: refund.id })).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_payment.refund')))
    .toMatchObject([{ entityId: String(refund.id), createdAt: refundAt }])
})

it('rejects invalid guest payments', async () => {
  const { adminId, memberId, match, entryId } = await setupGuest()
  const [memberEntry] = await testDb.insert(entries).values({ matchId: match.id, memberId, kind: 'member' }).returning()
  const input = { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }
  expect(await recordGuestPayment(testDb, { ...input, actorId: memberId })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await recordGuestPayment(testDb, { ...input, entryId: 999 })).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await recordGuestPayment(testDb, { ...input, entryId: memberEntry.id })).toEqual({ ok: false, code: 'NOT_GUEST' })
  expect(await recordGuestPayment(testDb, { ...input, amountAgorot: 0 })).toEqual({ ok: false, code: 'INVALID_AMOUNT' })

  const [paidGuest] = await testDb.insert(entries).values({
    matchId: match.id, kind: 'guest', guestName: 'Paid guest', hostMemberId: memberId,
  }).returning()
  valueOf(await recordGuestPayment(testDb, { ...input, entryId: paidGuest.id }))
  const before = await monthSummary(testDb, '2027-03')
  expect(before.guestCollectedAgorot).toBe(3500)

  const rejected = await recordGuestPayment(testDb, { ...input, amountAgorot: -3500 })
  expect(rejected).toEqual({ ok: false, code: 'INVALID_AMOUNT' })
  expect(await testDb.select().from(guestPayments).where(eq(guestPayments.entryId, entryId))).toEqual([])
  expect(await monthSummary(testDb, '2027-03')).toEqual(before)
})

it('calculates the monthly pot separately from member debt and upserts field rent', async () => {
  const { adminId, memberId, entryId } = await setupGuest()
  const month = '2027-03'
  await addCharge(memberId, month, 7000)
  await recordPayment(testDb, { actorId: adminId, memberId, amountAgorot: 5000, paidAt: now, method: 'paybox' })
  await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now })
  const input = { actorId: adminId, month, fieldCostAgorot: 20000 }
  const initial = valueOf(await setMonthlyExpense(testDb, { ...input, fieldCostAgorot: 18000 }))
  expect(valueOf(await setMonthlyExpense(testDb, input))).toMatchObject({
    id: initial.id, billingMonth: month, fieldCostAgorot: 20000, updatedBy: adminId,
  })
  expect(await monthSummary(testDb, month)).toEqual({
    chargesAgorot: 7000, memberCollectedAgorot: 5000, guestCollectedAgorot: 3500, expenseAgorot: 20000,
    collectedAgorot: 8500, differenceAgorot: -11500, outstandingAgorot: 2000,
  })
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'expense.set')))
    .toMatchObject([{ entityId: month }, { entityId: month }])
})

it('uses the settings rent for months without an expense and keeps an override', async () => {
  const { adminId } = await setupMember()
  await testDb.insert(settings).values({ key: 'fieldRentAgorot', value: '25000' })

  expect((await monthSummary(testDb, '2027-05')).expenseAgorot).toBe(25000)

  await setMonthlyExpense(testDb, { actorId: adminId, month: '2027-05', fieldCostAgorot: 20000 })
  expect((await monthSummary(testDb, '2027-05')).expenseAgorot).toBe(20000)

  await testDb.update(settings).set({ value: '30000' }).where(eq(settings.key, 'fieldRentAgorot'))
  expect((await monthSummary(testDb, '2027-05')).expenseAgorot).toBe(20000)
})

it('stores an explicit zero expense instead of falling back to the settings rent', async () => {
  const { adminId } = await setupMember()
  await testDb.insert(settings).values({ key: 'fieldRentAgorot', value: '30000' })
  expect((await monthSummary(testDb, '2027-06')).expenseAgorot).toBe(30000)

  await setMonthlyExpense(testDb, { actorId: adminId, month: '2027-06', fieldCostAgorot: 0 })
  expect((await monthSummary(testDb, '2027-06')).expenseAgorot).toBe(0)
})

it('rejects invalid or unauthorized expense updates', async () => {
  const { adminId, memberId } = await setupMember()
  await testDb.insert(settings).values({ key: 'fieldRentAgorot', value: '0' })
  const input = { actorId: adminId, month: '2027-03', fieldCostAgorot: 20000 }
  expect(await setMonthlyExpense(testDb, { ...input, actorId: memberId })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await setMonthlyExpense(testDb, { ...input, month: '2027-13' })).toEqual({ ok: false, code: 'INVALID_AMOUNT' })
  expect(await setMonthlyExpense(testDb, { ...input, fieldCostAgorot: -1 })).toEqual({ ok: false, code: 'INVALID_AMOUNT' })
  expect((await monthSummary(testDb, input.month)).expenseAgorot).toBe(0)
})

it('excludes waived amounts from balance, bill due, and the pot’s charge total', async () => {
  const { memberId } = await setupMember()
  const month = '2027-03'
  await addCharge(memberId, month, 3500)
  await testDb.update(charges).set({ status: 'waived' }).where(eq(charges.memberId, memberId))
  await addCharge(memberId, month, 7000, '19')
  expect(await memberBalance(testDb, memberId)).toEqual({ chargesAgorot: 7000, paidAgorot: 0, balanceAgorot: 7000 })
  expect(await memberBill(testDb, memberId, month)).toMatchObject({ dueAgorot: 7000 })
  expect(await monthSummary(testDb, month)).toMatchObject({ chargesAgorot: 7000, outstandingAgorot: 7000 })
})

it('removes confirmed entries and expires the queue on scheduled cancellation without creating charges', async () => {
  const { adminId, memberId, match } = await setupGuest()
  const [other] = await testDb.insert(users).values({ name: 'Other' }).returning()
  await testDb.insert(entries).values([
    { matchId: match.id, memberId, kind: 'member', status: 'confirmed' },
    { matchId: match.id, memberId: adminId, kind: 'member', status: 'offered' },
    { matchId: match.id, memberId: other.id, kind: 'member', status: 'queued' },
  ])
  expect(await cancelMatch(testDb, { actorId: adminId, matchId: match.id, now, reason: 'match cancelled' }))
    .toMatchObject({ ok: true, value: { status: 'cancelled' } })
  expect((await testDb.select().from(entries).orderBy(entries.id)).map(row => row.status))
    .toEqual(['removed', 'removed', 'expired', 'expired'])
  expect(await lockMatch(testDb, match.id, now)).toEqual({ ok: true, value: { chargesCreated: 0, transitioned: false } })
  expect(await testDb.select().from(charges)).toEqual([])
})

it('refunds guest payments when a scheduled match is cancelled pre-lock', async () => {
  const { adminId, match, entryId } = await setupGuest()
  const payment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }))
  expect(payment.kind).toBe('payment')

  const cancelResult = await cancelMatch(testDb, {
    actorId: adminId,
    matchId: match.id,
    now,
    reason: 'rain cancellation',
  })
  expect(cancelResult).toMatchObject({ ok: true, value: { status: 'cancelled' } })

  const [refundRow] = await testDb.select().from(guestPayments)
    .where(eq(guestPayments.refundOfId, payment.id))
  expect(refundRow).toMatchObject({
    kind: 'refund',
    amountAgorot: -3500,
    entryId,
    refundOfId: payment.id,
  })

  expect((await monthSummary(testDb, '2027-03')).guestCollectedAgorot).toBe(0)

  const [entry] = await testDb.select().from(entries).where(eq(entries.id, entryId))
  expect(entry.status).toBe('removed')

  expect(await testDb.select().from(charges)).toEqual([])
})

it('waives charges and reverses guest money without replacing the original payment on post-lock cancellation', async () => {
  const { adminId, memberId, match, entryId } = await setupGuest()
  await testDb.insert(entries).values([
    { matchId: match.id, memberId, kind: 'member' },
    { matchId: match.id, memberId: adminId, kind: 'member' },
  ])
  expect(await lockMatch(testDb, match.id, now)).toEqual({ ok: true, value: { chargesCreated: 2, transitioned: true } })
  const payment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }))
  const input = { actorId: adminId, matchId: match.id, now, reason: '  match cancelled  ' }
  expect(await cancelMatch(testDb, input)).toMatchObject({ ok: true, value: { status: 'cancelled' } })
  expect(await cancelMatch(testDb, input)).toEqual({ ok: false, code: 'ALREADY_CANCELLED' })
  const waiver = { status: 'waived', waivedBy: adminId, waiveReason: 'match cancelled', updatedAt: now }
  expect(await testDb.select().from(charges)).toMatchObject([waiver, waiver])
  const [original, refund, ...extra] = await testDb.select().from(guestPayments).orderBy(guestPayments.id)
  expect(original).toEqual(payment)
  expect(refund).toMatchObject({ kind: 'refund', refundOfId: payment.id, amountAgorot: -3500, paidAt: now })
  expect(extra).toEqual([])
  expect(await monthSummary(testDb, '2027-03')).toMatchObject({ guestCollectedAgorot: 0, chargesAgorot: 0 })
  expect((await memberBalance(testDb, memberId)).balanceAgorot).toBe(0)
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'match.cancel')))
    .toMatchObject([{ actorId: adminId, entityId: String(match.id), detail: { reason: 'match cancelled' }, createdAt: now }])
})

it('does not duplicate a manual guest refund racing cancellation of a locked match', async () => {
  const { adminId, match, entryId } = await setupGuest()
  const [second] = await testDb.insert(users).values({ name: 'Second admin', role: 'admin' }).returning()
  await testDb.update(matches).set({ status: 'locked' }).where(eq(matches.id, match.id))
  const payment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }))
  const [cancelled, manualRefund] = await Promise.all([
    cancelMatch(testDb, { actorId: adminId, matchId: match.id, now, reason: 'match cancelled' }),
    refundGuestPayment(testDb, { actorId: second.id, guestPaymentId: payment.id, now }),
  ])
  expect(cancelled).toMatchObject({ ok: true, value: { status: 'cancelled' } })
  if (!manualRefund.ok) expect(manualRefund.code).toBe('ALREADY_REFUNDED')
  expect(await testDb.select().from(guestPayments).where(eq(guestPayments.refundOfId, payment.id)))
    .toMatchObject([{ kind: 'refund', amountAgorot: -3500 }])
})

it('rejects cancelling a played match without touching charges or guest payments', async () => {
  const { adminId, memberId, match, entryId } = await setupGuest()
  await testDb.insert(entries).values([{ matchId: match.id, memberId, kind: 'member' }])
  await lockMatch(testDb, match.id, now)
  const payment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }))
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))

  expect(await cancelMatch(testDb, { actorId: adminId, matchId: match.id, now, reason: 'weather' }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })

  expect(await testDb.select().from(charges)).toMatchObject([{ status: 'charged' }])
  expect(await testDb.select().from(guestPayments).where(eq(guestPayments.id, payment.id)))
    .toMatchObject([{ kind: 'payment' }])
  expect(await testDb.select().from(guestPayments).where(eq(guestPayments.refundOfId, payment.id))).toEqual([])
})

it('records guest payments on a played match but rejects them once cancelled', async () => {
  const played = await setupGuest('2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, played.match.id))
  expect(await recordGuestPayment(testDb, { actorId: played.adminId, entryId: played.entryId, amountAgorot: 3500, paidAt: now }))
    .toMatchObject({ ok: true, value: { kind: 'payment' } })

  const cancelled = await setupGuest('2027-04-06')
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, cancelled.match.id))
  expect(await recordGuestPayment(testDb, { actorId: cancelled.adminId, entryId: cancelled.entryId, amountAgorot: 3500, paidAt: now }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})

it('refunds a guest payment on a played match', async () => {
  const { adminId, match, entryId } = await setupGuest()
  const payment = valueOf(await recordGuestPayment(testDb, { actorId: adminId, entryId, amountAgorot: 3500, paidAt: now }))
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await refundGuestPayment(testDb, { actorId: adminId, guestPaymentId: payment.id, now }))
    .toMatchObject({ ok: true, value: { kind: 'refund', refundOfId: payment.id } })
})

it('rejects cancellation by a non-admin, without a valid reason, or for a missing match', async () => {
  const { adminId, memberId, match } = await setupGuest()
  const input = { actorId: adminId, matchId: match.id, now, reason: 'match cancelled' }
  expect(await cancelMatch(testDb, { ...input, actorId: memberId })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await cancelMatch(testDb, { ...input, reason: '  ' })).toEqual({ ok: false, code: 'INVALID_REASON' })
  expect(await cancelMatch(testDb, { ...input, reason: 'x'.repeat(256) })).toEqual({ ok: false, code: 'INVALID_REASON' })
  expect(await cancelMatch(testDb, { ...input, matchId: 999 })).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await testDb.select().from(matches)).toMatchObject([{ status: 'scheduled' }])
})

it('leaves a declined answer untouched and uncharged when a scheduled match is cancelled', async () => {
  const { adminId, memberId } = await setupMember()
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.insert(entries).values({ matchId: match.id, memberId, kind: 'member', status: 'declined' })
  expect(await cancelMatch(testDb, { actorId: adminId, matchId: match.id, now, reason: 'match cancelled' }))
    .toMatchObject({ ok: true, value: { status: 'cancelled' } })
  expect((await testDb.select().from(entries)).map(row => row.status)).toEqual(['declined'])
  expect(await testDb.select().from(charges)).toEqual([])
})

it('lists confirmed guest entries for a month with host name and payment state', async () => {
  const { adminId } = await setupMember()
  const [host] = await testDb.insert(users).values([{ name: 'Host Name', nickname: 'Host Nick' }]).returning()
  const march = await createMatchForDate(testDb, '2027-03-16')
  const april = await createMatchForDate(testDb, '2027-04-06')
  const inserted = await testDb.insert(entries).values([
    { matchId: march.id, kind: 'guest', guestName: 'Unpaid', hostMemberId: host.id, status: 'confirmed' },
    { matchId: march.id, kind: 'guest', guestName: 'Paid', hostMemberId: host.id, status: 'confirmed' },
    { matchId: march.id, kind: 'guest', guestName: 'Refunded', hostMemberId: host.id, status: 'confirmed' },
    { matchId: march.id, kind: 'guest', guestName: 'Queued', hostMemberId: host.id, status: 'queued' },
    { matchId: march.id, kind: 'guest', guestName: 'Removed', hostMemberId: host.id, status: 'removed' },
    { matchId: april.id, kind: 'guest', guestName: 'April', hostMemberId: host.id, status: 'confirmed' },
  ]).returning()
  const unpaid = inserted[0]
  const paid = inserted[1]
  const refunded = inserted[2]
  await recordGuestPayment(testDb, { actorId: adminId, entryId: paid.id, amountAgorot: 3500, paidAt: now })
  const refundedPayment = valueOf(await recordGuestPayment(testDb, {
    actorId: adminId, entryId: refunded.id, amountAgorot: 4000, paidAt: now,
  }))
  expect((await refundGuestPayment(testDb, { actorId: adminId, guestPaymentId: refundedPayment.id, now })).ok).toBe(true)

  const rows = await listMonthlyGuestEntries(testDb, '2027-03')

  expect(rows.map(row => ({
    guestName: row.guestName, hostName: row.hostName, status: row.status,
    paidAgorot: row.paidAgorot, refundedAgorot: row.refundedAgorot,
  }))).toEqual([
    { guestName: 'Paid', hostName: 'Host Nick', status: 'paid', paidAgorot: 3500, refundedAgorot: null },
    { guestName: 'Refunded', hostName: 'Host Nick', status: 'refunded', paidAgorot: null, refundedAgorot: 4000 },
    { guestName: 'Unpaid', hostName: 'Host Nick', status: 'unpaid', paidAgorot: null, refundedAgorot: null },
  ])
  expect(rows.map(row => row.entryId)).toEqual([paid.id, refunded.id, unpaid.id])
  expect(rows[0]).toMatchObject({ matchCostAgorot: march.costAgorot, matchStatus: 'scheduled' })
  expect(rows).toHaveLength(3)
})

it('attributes payments to the match billing month regardless of paidAt', async () => {
  const { adminId } = await setupMember()
  const [host] = await testDb.insert(users).values([{ name: 'Host Name' }]).returning()
  const march = await createMatchForDate(testDb, '2027-03-30')
  const [guest] = await testDb.insert(entries).values({
    matchId: march.id, kind: 'guest', guestName: 'Late Pay', hostMemberId: host.id, status: 'confirmed',
  }).returning()
  await recordGuestPayment(testDb, {
    actorId: adminId, entryId: guest.id, amountAgorot: 2500, paidAt: new Date('2027-04-01T10:00:00Z'),
  })

  const marchRows = await listMonthlyGuestEntries(testDb, '2027-03')
  expect(marchRows).toMatchObject([{ guestName: 'Late Pay', status: 'paid', paidAgorot: 2500 }])
  expect(await listMonthlyGuestEntries(testDb, '2027-04')).toEqual([])
})

it('filters monthly guest entries by host member', async () => {
  await setupMember()
  const [ana, ben] = await testDb.insert(users).values([{ name: 'Ana' }, { name: 'Ben' }]).returning()
  const match = await createMatchForDate(testDb, '2027-03-16')
  await testDb.insert(entries).values([
    { matchId: match.id, kind: 'guest', guestName: 'Ana Guest', hostMemberId: ana.id, status: 'confirmed' },
    { matchId: match.id, kind: 'guest', guestName: 'Ben Guest', hostMemberId: ben.id, status: 'confirmed' },
  ])

  expect((await listMonthlyGuestEntries(testDb, '2027-03', { hostMemberId: ana.id }))
    .map(row => row.guestName)).toEqual(['Ana Guest'])
  expect(await listMonthlyGuestEntries(testDb, '2027-03', { hostMemberId: 'missing' })).toEqual([])
})

it('lists previous months with remaining unpaid balances and omits settled or waived months', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2026-10', 2500, '10')
  await testDb.update(charges).set({ status: 'waived' }).where(eq(charges.billingMonth, '2026-10'))
  await addCharge(memberId, '2026-11', 3500, '12')
  await addCharge(memberId, '2026-12', 5000, '12')
  await addCharge(memberId, '2027-01', 3000, '05')

  await recordPayment(testDb, { actorId: adminId, memberId, amountAgorot: 4000, paidAt: now, method: 'cash' })

  expect(await listPreviousMonthBalances(testDb, memberId, '2027-01')).toEqual([
    { billingMonth: '2026-12', amountAgorot: 4500 },
  ])
})

it('orders multiple previous balances oldest first and excludes the current month', async () => {
  const { memberId } = await setupMember()
  await addCharge(memberId, '2026-10', 2000, '10')
  await addCharge(memberId, '2026-11', 3000, '10')
  await addCharge(memberId, '2026-12', 4000, '10')
  await addCharge(memberId, '2026-09', 5000, '10')
  await testDb.update(charges).set({ status: 'waived' }).where(eq(charges.billingMonth, '2026-09'))

  expect(await listPreviousMonthBalances(testDb, memberId, '2027-01')).toEqual([
    { billingMonth: '2026-10', amountAgorot: 2000 },
    { billingMonth: '2026-11', amountAgorot: 3000 },
    { billingMonth: '2026-12', amountAgorot: 4000 },
  ])
  expect(await listPreviousMonthBalances(testDb, memberId, '2026-12')).toEqual([
    { billingMonth: '2026-10', amountAgorot: 2000 },
    { billingMonth: '2026-11', amountAgorot: 3000 },
  ])
})
