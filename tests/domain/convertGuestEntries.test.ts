import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import {
  auditLog, charges, entries, guestPayments, matches, paymentAllocations, payments,
} from '@/db/schema'
import {
  convertGuestEntriesToMember, listConvertibleGuestEntries, memberBalance, memberBill,
  recordGuestPayment, refundGuestPayment,
} from '@/domain/billing'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { billingMonthOf } from '@/lib/time'
import { insertGuest, resetDb, testDb } from '../db'

const now = new Date('2027-03-30T11:00:00Z')
beforeEach(resetDb)

async function setup() {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const target = (await createMember(testDb, { name: 'Target' })).member
  const host = (await createMember(testDb, { name: 'Host' })).member
  return { admin, target, host }
}

it('converts selected guest entries to an active member and audits each entry', async () => {
  const { admin, target, host } = await setup()
  const match = await createMatchForDate(testDb, '2027-03-30')
  const guest = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: '  Old Guest  ', now })
  await testDb.update(entries).set({ attended: true }).where(eq(entries.id, guest.id))

  const result = await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [guest.id], now,
  })
  expect(result).toMatchObject({
    ok: true,
    value: { chargesCreated: 0, transferredGuestPayments: 0 },
  })
  if (!result.ok) throw new Error(result.code)
  expect(result.value.entries).toMatchObject([{
    id: guest.id, kind: 'member', memberId: target.id, guestName: null, hostMemberId: null,
    status: 'confirmed', attended: true,
  }])

  const [stored] = await testDb.select().from(entries).where(eq(entries.id, guest.id))
  expect(stored).toMatchObject({
    kind: 'member', memberId: target.id, guestName: null, hostMemberId: null, attended: true,
  })
  const audit = (await testDb.select().from(auditLog).where(eq(auditLog.action, 'entry.convert_to_member')))
  expect(audit).toHaveLength(1)
  expect(audit[0]).toMatchObject({ actorId: admin.id, entity: 'entry', entityId: String(guest.id) })
  expect(audit[0].detail).toMatchObject({
    guestName: 'Old Guest', hostMemberId: host.id, matchId: match.id,
  })
})

it('creates one charge for each played or locked match and none for a scheduled match', async () => {
  const { admin, target, host } = await setup()
  const scheduled = await createMatchForDate(testDb, '2027-03-30')
  const locked = await createMatchForDate(testDb, '2027-04-06')
  const played = await createMatchForDate(testDb, '2027-04-13')
  await testDb.update(matches).set({ status: 'locked' }).where(eq(matches.id, locked.id))
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, played.id))
  const guestScheduled = await insertGuest(testDb, { hostMemberId: host.id, matchId: scheduled.id, name: 'Sched', now })
  const guestLocked = await insertGuest(testDb, { hostMemberId: host.id, matchId: locked.id, name: 'Lock', now })
  const guestPlayed = await insertGuest(testDb, { hostMemberId: host.id, matchId: played.id, name: 'Play', now })

  const scheduledResult = await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [guestScheduled.id], now,
  })
  expect(scheduledResult).toMatchObject({ ok: true, value: { chargesCreated: 0 } })
  expect(await testDb.select().from(charges)).toHaveLength(0)

  const result = await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [guestLocked.id, guestPlayed.id], now,
  })
  expect(result).toMatchObject({ ok: true, value: { chargesCreated: 2 } })
  const rows = await testDb.select().from(charges).orderBy(charges.id)
  expect(rows).toHaveLength(2)
  for (const [row, match] of [[rows[0], locked], [rows[1], played]] as const) {
    expect(row).toMatchObject({
      matchId: match.id, memberId: target.id, amountAgorot: match.costAgorot,
      billingMonth: billingMonthOf(match.kickoffAt), status: 'charged',
    })
  }
})

it('transfers an active guest payment as refund plus member payment in the match month', async () => {
  const { admin, target, host } = await setup()
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  const guest = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: 'Dani', now })
  const recorded = await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: guest.id, amountAgorot: match.costAgorot, paidAt: now, note: 'cash',
  })
  if (!recorded.ok) throw new Error(recorded.code)

  const result = await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [guest.id], now,
  })
  expect(result).toMatchObject({ ok: true, value: { chargesCreated: 1, transferredGuestPayments: 1 } })

  const guestRows = await testDb.select().from(guestPayments).orderBy(guestPayments.id)
  expect(guestRows).toHaveLength(2)
  expect(guestRows[0]).toMatchObject({ kind: 'payment', amountAgorot: match.costAgorot })
  expect(guestRows[1]).toMatchObject({
    kind: 'refund', amountAgorot: -match.costAgorot, refundOfId: recorded.value.id,
  })

  const memberPayments = await testDb.select().from(payments)
  expect(memberPayments).toHaveLength(1)
  expect(memberPayments[0]).toMatchObject({
    memberId: target.id, amountAgorot: match.costAgorot, method: 'other', recordedBy: admin.id,
  })
  const allocations = await testDb.select().from(paymentAllocations)
  expect(allocations).toMatchObject([{
    paymentId: memberPayments[0].id, billingMonth: billingMonthOf(match.kickoffAt),
    amountAgorot: match.costAgorot,
  }])

  const month = billingMonthOf(match.kickoffAt)
  expect(await memberBalance(testDb, target.id)).toEqual({
    chargesAgorot: match.costAgorot, paidAgorot: match.costAgorot, balanceAgorot: 0,
  })
  expect((await memberBill(testDb, target.id, month)).dueAgorot).toBe(0)
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'payment.record')))
    .toMatchObject([{ actorId: admin.id, entity: 'payment', entityId: String(memberPayments[0].id) }])
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_payment.refund')))
    .toMatchObject([{ actorId: admin.id, entity: 'guest_payment', entityId: String(guestRows[1].id) }])
})

it('leaves an already refunded guest payment untouched', async () => {
  const { admin, target, host } = await setup()
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  const guest = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: 'Dani', now })
  const recorded = await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: guest.id, amountAgorot: match.costAgorot, paidAt: now,
  })
  if (!recorded.ok) throw new Error(recorded.code)
  const refund = await refundGuestPayment(testDb, {
    actorId: admin.id, guestPaymentId: recorded.value.id, now,
  })
  expect(refund.ok).toBe(true)
  const before = await testDb.select().from(guestPayments).orderBy(guestPayments.id)

  const result = await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [guest.id], now,
  })
  expect(result).toMatchObject({ ok: true, value: { chargesCreated: 1, transferredGuestPayments: 0 } })
  expect(await testDb.select().from(guestPayments).orderBy(guestPayments.id)).toEqual(before)
  expect(await testDb.select().from(payments)).toHaveLength(0)
  const month = billingMonthOf(match.kickoffAt)
  expect((await memberBill(testDb, target.id, month)).dueAgorot).toBe(match.costAgorot)
})

it('leaves any leftover transferred amount as member credit', async () => {
  const { admin, target, host } = await setup()
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  const guest = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: 'Dani', now })
  const paid = match.costAgorot + 1500
  const recorded = await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: guest.id, amountAgorot: paid, paidAt: now,
  })
  if (!recorded.ok) throw new Error(recorded.code)

  const result = await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [guest.id], now,
  })
  expect(result).toMatchObject({ ok: true, value: { chargesCreated: 1, transferredGuestPayments: 1 } })
  expect(await testDb.select().from(paymentAllocations)).toMatchObject([{
    billingMonth: billingMonthOf(match.kickoffAt), amountAgorot: match.costAgorot,
  }])
  expect(await memberBalance(testDb, target.id)).toEqual({
    chargesAgorot: match.costAgorot, paidAgorot: paid, balanceAgorot: -1500,
  })
})

it('rejects invalid conversions atomically without writes', async () => {
  const { admin, target, host } = await setup()
  const match = await createMatchForDate(testDb, '2027-03-30')
  const guest = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: 'Dani', now })
  const otherMember = (await createMember(testDb, { name: 'Other' })).member
  const disabled = (await createMember(testDb, { name: 'Disabled', status: 'disabled' })).member
  const [memberEntry] = await testDb.insert(entries).values({
    matchId: match.id, kind: 'member', memberId: otherMember.id, status: 'confirmed',
  }).returning()

  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [], now,
  })).toEqual({ ok: false, code: 'NO_ENTRIES' })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: host.id, memberId: target.id, entryIds: [guest.id], now,
  })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: 'missing', entryIds: [guest.id], now,
  })).toEqual({ ok: false, code: 'MEMBER_NOT_FOUND' })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: disabled.id, entryIds: [guest.id], now,
  })).toEqual({ ok: false, code: 'TARGET_NOT_ACTIVE' })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [999999], now,
  })).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [memberEntry.id], now,
  })).toEqual({ ok: false, code: 'NOT_GUEST' })

  const withdrawn = await insertGuest(testDb, { hostMemberId: host.id, matchId: match.id, name: 'Withdrawn', now })
  await testDb.update(entries).set({ status: 'withdrawn' }).where(eq(entries.id, withdrawn.id))
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [withdrawn.id], now,
  })).toEqual({ ok: false, code: 'NOT_CONFIRMED' })

  const cancelledMatch = await createMatchForDate(testDb, '2027-04-06')
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, cancelledMatch.id))
  const cancelledGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: cancelledMatch.id, name: 'Cancel', now,
  })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [cancelledGuest.id], now,
  })).toEqual({ ok: false, code: 'MATCH_CANCELLED' })

  const occupiedMatch = await createMatchForDate(testDb, '2027-04-13')
  await testDb.update(matches).set({ status: 'locked' }).where(eq(matches.id, occupiedMatch.id))
  await testDb.insert(entries).values({
    matchId: occupiedMatch.id, kind: 'member', memberId: target.id, status: 'declined',
  })
  const occupiedGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: occupiedMatch.id, name: 'Occupied', now,
  })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [occupiedGuest.id], now,
  })).toEqual({ ok: false, code: 'MEMBER_ALREADY_IN_MATCH' })

  const duplicateMatch = await createMatchForDate(testDb, '2027-04-20')
  await testDb.update(matches).set({ status: 'locked' }).where(eq(matches.id, duplicateMatch.id))
  const dupA = await insertGuest(testDb, { hostMemberId: host.id, matchId: duplicateMatch.id, name: 'Dup A', now })
  const dupB = await insertGuest(testDb, { hostMemberId: host.id, matchId: duplicateMatch.id, name: 'Dup B', now })
  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [dupA.id, dupB.id], now,
  })).toEqual({ ok: false, code: 'MEMBER_ALREADY_IN_MATCH' })

  const atomicMatch = await createMatchForDate(testDb, '2027-04-27')
  await testDb.update(matches).set({ status: 'locked' }).where(eq(matches.id, atomicMatch.id))
  const validGuest = await insertGuest(testDb, { hostMemberId: host.id, matchId: atomicMatch.id, name: 'Valid', now })
  const badMember = (await createMember(testDb, { name: 'Bad Member' })).member
  const [badMemberEntry] = await testDb.insert(entries).values({
    matchId: atomicMatch.id, kind: 'member', memberId: badMember.id, status: 'confirmed',
  }).returning()
  const auditBefore = await testDb.select().from(auditLog)
  const entriesBefore = await testDb.select().from(entries).orderBy(entries.id)

  expect(await convertGuestEntriesToMember(testDb, {
    actorId: admin.id, memberId: target.id, entryIds: [validGuest.id, badMemberEntry.id], now,
  })).toEqual({ ok: false, code: 'NOT_GUEST' })

  expect(await testDb.select().from(entries).orderBy(entries.id)).toEqual(entriesBefore)
  expect(await testDb.select().from(charges)).toHaveLength(0)
  expect(await testDb.select().from(payments)).toHaveLength(0)
  expect(await testDb.select().from(auditLog)).toEqual(auditBefore)
})

it('lists only convertible guest entries sorted by guest and host names with active payment flag', async () => {
  const { admin, target } = await setup()
  const host2 = (await createMember(testDb, { name: 'Amy' })).member
  const laterHost = (await createMember(testDb, { name: 'Zed' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  const cancelled = await createMatchForDate(testDb, '2027-04-06')
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, cancelled.id))
  const occupied = await createMatchForDate(testDb, '2027-04-13')
  await testDb.insert(entries).values({
    matchId: occupied.id, kind: 'member', memberId: target.id, status: 'declined',
  })

  const activeGuest = await insertGuest(testDb, { hostMemberId: host2.id, matchId: match.id, name: 'Dani', now })
  const refundedGuest = await insertGuest(testDb, { hostMemberId: laterHost.id, matchId: match.id, name: 'Dani', now })
  const aviGuest = await insertGuest(testDb, { hostMemberId: laterHost.id, matchId: match.id, name: 'Avi', now })
  const cancelledGuest = await insertGuest(testDb, {
    hostMemberId: host2.id, matchId: cancelled.id, name: 'Cancel', now,
  })
  const occupiedGuest = await insertGuest(testDb, {
    hostMemberId: host2.id, matchId: occupied.id, name: 'Occupied', now,
  })
  const queuedGuest = await insertGuest(testDb, { hostMemberId: host2.id, matchId: match.id, name: 'Queued', now })
  await testDb.update(entries).set({ status: 'queued' }).where(eq(entries.id, queuedGuest.id))

  const active = await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: activeGuest.id, amountAgorot: 3500, paidAt: now,
  })
  if (!active.ok) throw new Error(active.code)
  const refunded = await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: refundedGuest.id, amountAgorot: 3500, paidAt: now,
  })
  if (!refunded.ok) throw new Error(refunded.code)
  const refund = await refundGuestPayment(testDb, {
    actorId: admin.id, guestPaymentId: refunded.value.id, now,
  })
  expect(refund.ok).toBe(true)

  const rows = await listConvertibleGuestEntries(testDb, target.id)
  expect(rows.map(r => ({ entryId: r.entryId, guestName: r.guestName, hostName: r.hostName }))).toEqual([
    { entryId: aviGuest.id, guestName: 'Avi', hostName: 'Zed' },
    { entryId: activeGuest.id, guestName: 'Dani', hostName: 'Amy' },
    { entryId: refundedGuest.id, guestName: 'Dani', hostName: 'Zed' },
  ])
  expect(rows.map(r => r.hasActivePayment)).toEqual([false, true, false])
  expect(rows[0]).toMatchObject({
    matchId: match.id, matchDate: '2027-03-30', kickoffAt: match.kickoffAt,
  })
  expect(rows.map(r => r.entryId)).not.toContain(cancelledGuest.id)
  expect(rows.map(r => r.entryId)).not.toContain(occupiedGuest.id)
  expect(rows.map(r => r.entryId)).not.toContain(queuedGuest.id)
})
