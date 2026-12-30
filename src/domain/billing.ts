import { and, asc, eq, inArray, lt, ne, sum } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Db, Executor, Tx } from '@/db'
import { charges, entries, expenses, guestPayments, matches, users, paymentAllocations, payments } from '@/db/schema'
import { err, ok, type Result } from '@/lib/result'
import { billingMonthOf } from '@/lib/time'
import { writeAudit } from './audit'
import { allocateAvailableCredit } from './allocations'
import { chargeAddedMember, isValidReason, lockAdminActor, type Charge } from './charges'
import { lockMatch, type Entry } from './entries'
import type { Match } from './matches'
import { getSettings } from './settings'

export type Payment = typeof payments.$inferSelect
export type GuestPayment = typeof guestPayments.$inferSelect
export type Expense = typeof expenses.$inferSelect

type BillAllocation = {
  billingMonth: string
  amountAgorot: number
  payment: Payment
}

function chargedTotal(db: Executor, memberId?: string, month?: string) {
  return db.select({ total: sum(charges.amountAgorot) }).from(charges).where(and(
    eq(charges.status, 'charged'),
    memberId === undefined ? undefined : eq(charges.memberId, memberId),
    month === undefined ? undefined : eq(charges.billingMonth, month),
  ))
}

export async function memberBalance(db: Db, memberId: string): Promise<{
  chargesAgorot: number; paidAgorot: number; balanceAgorot: number
}> {
  return db.transaction(async tx => {
    const [charged] = await chargedTotal(tx, memberId)
    const [paid] = await tx.select({ total: sum(payments.amountAgorot) })
      .from(payments).where(eq(payments.memberId, memberId))
    const chargesAgorot = Number(charged.total ?? 0)
    const paidAgorot = Number(paid.total ?? 0)
    return { chargesAgorot, paidAgorot, balanceAgorot: chargesAgorot - paidAgorot }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export type BillCharge = Charge & { matchDate: string; kickoffAt: Date }

export async function memberBill(db: Db, memberId: string, month: string): Promise<{
  charges: BillCharge[]; allocations: BillAllocation[]; dueAgorot: number
}> {
  return db.transaction(async tx => {
    const rows = await tx.select({ charge: charges, matchDate: matches.matchDate, kickoffAt: matches.kickoffAt })
      .from(charges).innerJoin(matches, eq(matches.id, charges.matchId))
      .where(and(eq(charges.memberId, memberId), eq(charges.billingMonth, month))).orderBy(charges.id)
    const billCharges = rows.map(({ charge, matchDate, kickoffAt }) => ({ ...charge, matchDate, kickoffAt }))
    const allocations = await tx.select({
      billingMonth: paymentAllocations.billingMonth, amountAgorot: paymentAllocations.amountAgorot, payment: payments,
    }).from(paymentAllocations).innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .where(and(eq(payments.memberId, memberId), eq(paymentAllocations.billingMonth, month)))
      .orderBy(paymentAllocations.id)
    const dueAgorot = billCharges.reduce((total, charge) => total + (charge.status === 'charged' ? charge.amountAgorot : 0), 0)
      - allocations.reduce((total, allocation) => total + allocation.amountAgorot, 0)
    return { charges: billCharges, allocations, dueAgorot }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export type PreviousMonthBalance = {
  billingMonth: string
  amountAgorot: number
}

export async function listPreviousMonthBalances(
  db: Db, memberId: string, beforeMonth: string,
): Promise<PreviousMonthBalance[]> {
  const charged = await db.select({
    billingMonth: charges.billingMonth,
    total: sum(charges.amountAgorot),
  }).from(charges).where(and(
    eq(charges.memberId, memberId),
    eq(charges.status, 'charged'),
    lt(charges.billingMonth, beforeMonth),
  )).groupBy(charges.billingMonth).orderBy(asc(charges.billingMonth))
  const allocated = await db.select({
    billingMonth: paymentAllocations.billingMonth,
    total: sum(paymentAllocations.amountAgorot),
  }).from(paymentAllocations)
    .innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
    .where(and(
      eq(payments.memberId, memberId),
      lt(paymentAllocations.billingMonth, beforeMonth),
    )).groupBy(paymentAllocations.billingMonth)
  const allocatedByMonth = new Map(
    allocated.map(row => [row.billingMonth, Number(row.total ?? 0)]),
  )
  return charged.map(row => ({
    billingMonth: row.billingMonth,
    amountAgorot: Number(row.total ?? 0) - (allocatedByMonth.get(row.billingMonth) ?? 0),
  })).filter(row => row.amountAgorot > 0)
}

type PaymentInput = {
  actorId: string
  memberId: string
  amountAgorot: number
  paidAt: Date
  method: Payment['method']
  note?: string
  targetMonth?: string
}

const isMonth = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
const isSignedAmount = (amount: number) => Number.isInteger(amount) && amount >= -2147483648 && amount <= 2147483647

export async function recordPayment(
  db: Db,
  { actorId, memberId, amountAgorot, paidAt, method, note, targetMonth }: PaymentInput,
): Promise<Result<Payment, 'FORBIDDEN' | 'MEMBER_NOT_FOUND' | 'INVALID_AMOUNT' | 'TARGET_MONTH_REQUIRED'>> {
  return db.transaction(async tx => {
    const ids = [...new Set([actorId, memberId])].sort()
    const locked = await tx.select({ id: users.id, role: users.role }).from(users)
      .where(inArray(users.id, ids)).orderBy(users.id).for('update')
    if (locked.find(member => member.id === actorId)?.role !== 'admin') return err('FORBIDDEN')
    if (!locked.some(member => member.id === memberId)) return err('MEMBER_NOT_FOUND')
    if (!isSignedAmount(amountAgorot) || amountAgorot === 0) return err('INVALID_AMOUNT')
    if (amountAgorot < 0 && !targetMonth) return err('TARGET_MONTH_REQUIRED')

    const row = { memberId, amountAgorot, paidAt, method, note: note ?? null, recordedBy: actorId, createdAt: paidAt }
    const [{ id }] = await tx.insert(payments).values(row).returning({ id: payments.id })
    const debts = await tx.select({ month: charges.billingMonth, total: sum(charges.amountAgorot) })
      .from(charges).where(and(eq(charges.memberId, memberId), eq(charges.status, 'charged')))
      .groupBy(charges.billingMonth).orderBy(charges.billingMonth)
    const allocations = await tx.select({ month: paymentAllocations.billingMonth, total: sum(paymentAllocations.amountAgorot) })
      .from(paymentAllocations).innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
      .where(eq(payments.memberId, memberId)).groupBy(paymentAllocations.billingMonth)
    const collected = new Map(allocations.map(({ month, total }) => [month, Number(total ?? 0)]))
    const outstanding = new Map(debts.map(({ month, total }) => [month, Number(total ?? 0) - (collected.get(month) ?? 0)]))
    const months = new Set<string>()
    if (targetMonth) months.add(targetMonth)
    for (const [month, debt] of outstanding) {
      if (debt > 0) months.add(month)
    }

    let remaining = Math.abs(amountAgorot)
    for (const billingMonth of months) {
      if (remaining === 0) break
      const capacity = (amountAgorot > 0 ? outstanding : collected).get(billingMonth) ?? 0
      if (capacity <= 0) continue
      const allocated = Math.min(remaining, capacity)
      await tx.insert(paymentAllocations).values({
        paymentId: id, billingMonth, amountAgorot: Math.sign(amountAgorot) * allocated, createdAt: paidAt,
      })
      remaining -= allocated
    }

    await writeAudit(tx, { actorId, action: 'payment.record', entity: 'payment', entityId: String(id), createdAt: paidAt })
    return ok({ id, ...row })
  })
}

export async function monthSummary(db: Db, month: string): Promise<{
  chargesAgorot: number; memberCollectedAgorot: number; guestCollectedAgorot: number; expenseAgorot: number;
  collectedAgorot: number; differenceAgorot: number; outstandingAgorot: number
}> {
  return db.transaction(async tx => {
    const [charged] = await chargedTotal(tx, undefined, month)
    const [allocated] = await tx.select({ total: sum(paymentAllocations.amountAgorot) })
      .from(paymentAllocations).where(eq(paymentAllocations.billingMonth, month))
    const guestMoney = await tx.select({ amount: sum(guestPayments.amountAgorot), kickoffAt: matches.kickoffAt })
      .from(guestPayments).innerJoin(entries, eq(entries.id, guestPayments.entryId))
      .innerJoin(matches, eq(matches.id, entries.matchId)).groupBy(matches.kickoffAt)
    const [expense] = await tx.select({ amount: expenses.fieldCostAgorot }).from(expenses)
      .where(eq(expenses.billingMonth, month))

    const chargesAgorot = Number(charged.total ?? 0)
    const memberCollectedAgorot = Number(allocated.total ?? 0)
    const guestCollectedAgorot = guestMoney.reduce((total, row) =>
      billingMonthOf(row.kickoffAt) === month ? total + Number(row.amount ?? 0) : total, 0)
    const expenseAgorot = expense?.amount ?? (await getSettings(tx)).fieldRentAgorot
    const collectedAgorot = memberCollectedAgorot + guestCollectedAgorot
    return {
      chargesAgorot, memberCollectedAgorot, guestCollectedAgorot, expenseAgorot, collectedAgorot,
      differenceAgorot: collectedAgorot - expenseAgorot, outstandingAgorot: chargesAgorot - memberCollectedAgorot,
    }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

type GuestPaymentInput = { actorId: string; entryId: number; amountAgorot: number; paidAt: Date; note?: string }
type RefundInput = { actorId: string; guestPaymentId: number; now: Date; note?: string }
type RefundError = 'NOT_FOUND' | 'ALREADY_REFUNDED' | 'INVALID_AMOUNT'

async function insertGuestMoney(tx: Tx, row: Omit<GuestPayment, 'id'>): Promise<GuestPayment> {
  const [{ id }] = await tx.insert(guestPayments).values(row).returning({ id: guestPayments.id })
  return { id, ...row }
}

export async function recordGuestPayment(
  db: Db,
  { actorId, entryId, amountAgorot, paidAt, note }: GuestPaymentInput,
): Promise<Result<GuestPayment, 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID_AMOUNT' | 'NOT_GUEST' | 'MATCH_FINISHED'>> {
  return db.transaction(async tx => {
    if (!await lockAdminActor(tx, actorId)) return err('FORBIDDEN')
    const [entry] = await tx.select({ kind: entries.kind, matchId: entries.matchId })
      .from(entries).where(eq(entries.id, entryId)).for('update')
    if (!entry) return err('NOT_FOUND')
    if (entry.kind !== 'guest') return err('NOT_GUEST')
    const [parent] = await tx.select({ status: matches.status }).from(matches).where(eq(matches.id, entry.matchId))
    if (parent?.status === 'cancelled') return err('MATCH_FINISHED')
    // Only a linked refund may subtract from the guest ledger.
    if (amountAgorot <= 0 || !isSignedAmount(amountAgorot)) return err('INVALID_AMOUNT')
    const payment = await insertGuestMoney(tx, {
      entryId, amountAgorot, paidAt, note: note ?? null, kind: 'payment',
      refundOfId: null, recordedBy: actorId, createdAt: paidAt,
    })
    await writeAudit(tx, {
      actorId, action: 'guest_payment.record', entity: 'guest_payment', entityId: String(payment.id), createdAt: paidAt,
    })
    return ok(payment)
  })
}

// Both refund paths hold the guest entry lock and use READ COMMITTED to see any prior refund.
async function insertGuestRefund(
  tx: Tx, original: GuestPayment, { actorId, now, note }: Omit<RefundInput, 'guestPaymentId'>,
): Promise<Result<GuestPayment, Exclude<RefundError, 'NOT_FOUND'>>> {
  const [existing] = await tx.select({ id: guestPayments.id }).from(guestPayments)
    .where(eq(guestPayments.refundOfId, original.id)).limit(1)
  if (existing) return err('ALREADY_REFUNDED')
  const amountAgorot = -original.amountAgorot
  if (amountAgorot === 0 || !isSignedAmount(amountAgorot)) return err('INVALID_AMOUNT')
  const refund = await insertGuestMoney(tx, {
    entryId: original.entryId, amountAgorot, paidAt: now, note: note ?? null, kind: 'refund',
    refundOfId: original.id, recordedBy: actorId, createdAt: now,
  })
  await writeAudit(tx, {
    actorId, action: 'guest_payment.refund', entity: 'guest_payment', entityId: String(refund.id), createdAt: now,
  })
  return ok(refund)
}

export async function refundGuestPayment(
  db: Db, input: RefundInput,
): Promise<Result<GuestPayment, 'FORBIDDEN' | RefundError | 'MATCH_FINISHED'>> {
  return db.transaction(async tx => {
    if (!await lockAdminActor(tx, input.actorId)) return err('FORBIDDEN')
    const [original] = await tx.select().from(guestPayments).where(eq(guestPayments.id, input.guestPaymentId))
    if (!original || original.kind !== 'payment') return err('NOT_FOUND')
    const [entry] = await tx.select({ id: entries.id, matchId: entries.matchId })
      .from(entries).where(eq(entries.id, original.entryId)).for('update')
    if (!entry) return err('NOT_FOUND')

    // If cancellation already reversed this payment, report that even though the
    // match is now cancelled. It is the more precise outcome and keeps the race stable.
    const [existingRefund] = await tx.select({ id: guestPayments.id }).from(guestPayments)
      .where(eq(guestPayments.refundOfId, original.id)).limit(1)
    if (existingRefund) return err('ALREADY_REFUNDED')

    const [parent] = await tx.select({ status: matches.status }).from(matches).where(eq(matches.id, entry.matchId))
    if (parent?.status === 'cancelled') return err('MATCH_FINISHED')
    return insertGuestRefund(tx, original, input)
  }, { isolationLevel: 'read committed' })
}

export type MatchGuestPayment = GuestPayment & {
  guestName: string | null
  hostMemberId: string | null
  hostName: string | null
}

export async function listGuestPayments(db: Db, matchId: number): Promise<MatchGuestPayment[]> {
  const hosts = alias(users, 'hosts')
  const rows = await db.select({
    payment: guestPayments,
    guestName: entries.guestName,
    hostMemberId: entries.hostMemberId,
    hostName: hosts.name,
  }).from(guestPayments)
    .innerJoin(entries, eq(entries.id, guestPayments.entryId))
    .leftJoin(hosts, eq(hosts.id, entries.hostMemberId))
    .where(eq(entries.matchId, matchId))
    .orderBy(guestPayments.paidAt, guestPayments.id)
  return rows.map(({ payment, guestName, hostMemberId, hostName }) => ({ ...payment, guestName, hostMemberId, hostName }))
}

export type MonthlyGuestEntry = {
  entryId: number
  guestName: string
  hostMemberId: string
  hostName: string
  matchId: number
  matchDate: string
  kickoffAt: Date
  matchCostAgorot: number
  matchStatus: (typeof matches.$inferSelect)['status']
  status: 'paid' | 'refunded' | 'unpaid'
  paidAgorot: number | null
  refundedAgorot: number | null
}

export async function listMonthlyGuestEntries(
  db: Db, month: string, options?: { hostMemberId?: string },
): Promise<MonthlyGuestEntry[]> {
  const hosts = alias(users, 'hosts')
  const rows = await db.select({
    entryId: entries.id,
    guestName: entries.guestName,
    hostMemberId: entries.hostMemberId,
    matchId: entries.matchId,
    matchDate: matches.matchDate,
    kickoffAt: matches.kickoffAt,
    matchCostAgorot: matches.costAgorot,
    matchStatus: matches.status,
    hostName: hosts.name,
    hostNickname: hosts.nickname,
  }).from(entries)
    .innerJoin(matches, eq(matches.id, entries.matchId))
    .leftJoin(hosts, eq(hosts.id, entries.hostMemberId))
    .where(and(
      eq(entries.kind, 'guest'),
      eq(entries.status, 'confirmed'),
      options?.hostMemberId === undefined ? undefined : eq(entries.hostMemberId, options.hostMemberId),
    ))
  const inMonth = rows.filter(row => billingMonthOf(row.kickoffAt) === month)
  if (inMonth.length === 0) return []

  const money = await db.select().from(guestPayments)
    .where(inArray(guestPayments.entryId, inMonth.map(row => row.entryId)))
  const paymentsByEntry = new Map<number, GuestPayment[]>()
  for (const payment of money) {
    const list = paymentsByEntry.get(payment.entryId) ?? []
    list.push(payment)
    paymentsByEntry.set(payment.entryId, list)
  }
  const refundedIds = new Set(money
    .filter(row => row.kind === 'refund' && row.refundOfId !== null)
    .map(row => row.refundOfId))
  return inMonth.map((row) => {
    const payments = paymentsByEntry.get(row.entryId) ?? []
    const active = payments.filter(payment => payment.kind === 'payment' && !refundedIds.has(payment.id))
    const status: MonthlyGuestEntry['status'] = active.length > 0 ? 'paid' : payments.length > 0 ? 'refunded' : 'unpaid'
    const refundedAgorot = status === 'refunded'
      ? payments.filter(payment => payment.kind === 'refund')
        .reduce((total, payment) => total + Math.abs(payment.amountAgorot), 0)
      : null
    return {
      entryId: row.entryId,
      guestName: row.guestName ?? '',
      hostMemberId: row.hostMemberId ?? '',
      hostName: row.hostNickname?.trim() || row.hostName || '',
      matchId: row.matchId,
      matchDate: row.matchDate,
      kickoffAt: row.kickoffAt,
      matchCostAgorot: row.matchCostAgorot,
      matchStatus: row.matchStatus,
      status,
      paidAgorot: status === 'paid' ? active.reduce((total, payment) => total + payment.amountAgorot, 0) : null,
      refundedAgorot,
    }
  }).sort((a, b) =>
    a.kickoffAt.getTime() - b.kickoffAt.getTime()
    || a.guestName.localeCompare(b.guestName)
    || a.entryId - b.entryId)
}

export type ConvertibleGuestEntry = {
  entryId: number
  matchId: number
  matchDate: string
  kickoffAt: Date
  guestName: string
  hostName: string | null
  hasActivePayment: boolean
}

export async function listConvertibleGuestEntries(db: Db, memberId: string): Promise<ConvertibleGuestEntry[]> {
  const hosts = alias(users, 'hosts')
  const occupiedRows = await db.select({ matchId: entries.matchId }).from(entries)
    .where(eq(entries.memberId, memberId))
  const occupied = new Set(occupiedRows.map(row => row.matchId))
  const rows = await db.select({
    entryId: entries.id,
    matchId: entries.matchId,
    matchDate: matches.matchDate,
    kickoffAt: matches.kickoffAt,
    guestName: entries.guestName,
    hostName: hosts.name,
  }).from(entries)
    .innerJoin(matches, eq(matches.id, entries.matchId))
    .leftJoin(hosts, eq(hosts.id, entries.hostMemberId))
    .where(and(eq(entries.kind, 'guest'), eq(entries.status, 'confirmed'), ne(matches.status, 'cancelled')))
    .orderBy(asc(entries.guestName), asc(hosts.name), asc(matches.matchDate))
  const candidates = rows.filter(row => !occupied.has(row.matchId))

  const activePaymentEntryIds = new Set<number>()
  const entryIds = candidates.map(row => row.entryId)
  if (entryIds.length > 0) {
    const money = await db.select().from(guestPayments).where(inArray(guestPayments.entryId, entryIds))
    const refundedIds = new Set(money
      .filter(row => row.kind === 'refund' && row.refundOfId !== null)
      .map(row => row.refundOfId))
    for (const row of money) {
      if (row.kind === 'payment' && !refundedIds.has(row.id)) activePaymentEntryIds.add(row.entryId)
    }
  }

  return candidates.map(row => ({
    ...row,
    guestName: row.guestName ?? '',
    hasActivePayment: activePaymentEntryIds.has(row.entryId),
  }))
}

export type ConvertGuestEntriesError =
  | 'FORBIDDEN' | 'NOT_FOUND' | 'MEMBER_NOT_FOUND' | 'TARGET_NOT_ACTIVE'
  | 'NOT_GUEST' | 'NOT_CONFIRMED' | 'MATCH_CANCELLED' | 'MEMBER_ALREADY_IN_MATCH' | 'NO_ENTRIES'

export async function convertGuestEntriesToMember(
  db: Db,
  { actorId, memberId, entryIds, now }: {
    actorId: string; memberId: string; entryIds: number[]; now: Date
  },
): Promise<Result<{
  entries: Entry[]
  chargesCreated: number
  transferredGuestPayments: number
}, ConvertGuestEntriesError>> {
  return db.transaction(async tx => {
    const ids = [...new Set(entryIds)].sort((a, b) => a - b)
    if (ids.length === 0) return err('NO_ENTRIES')

    const located = await tx.select({ matchId: entries.matchId }).from(entries).where(inArray(entries.id, ids))
    const matchIds = [...new Set(located.map(row => row.matchId))].sort((a, b) => a - b)
    const lockedMatches = matchIds.length === 0
      ? []
      : await tx.select().from(matches).where(inArray(matches.id, matchIds))
        .orderBy(asc(matches.id)).for('update')
    const matchById = new Map(lockedMatches.map(match => [match.id, match]))

    const userIds = [...new Set([actorId, memberId])].sort()
    const lockedUsers = await tx.select().from(users).where(inArray(users.id, userIds))
      .orderBy(asc(users.id)).for('update')
    const actor = lockedUsers.find(member => member.id === actorId)
    if (!actor || actor.role !== 'admin') return err('FORBIDDEN')
    const target = lockedUsers.find(member => member.id === memberId)
    if (!target) return err('MEMBER_NOT_FOUND')
    if (target.status !== 'active') return err('TARGET_NOT_ACTIVE')

    const lockedEntries = await tx.select().from(entries).where(inArray(entries.id, ids))
      .orderBy(asc(entries.id)).for('update')
    const entryById = new Map(lockedEntries.map(entry => [entry.id, entry]))
    const seenMatches = new Set<number>()
    for (const id of ids) {
      const entry = entryById.get(id)
      if (!entry) return err('NOT_FOUND')
      if (entry.kind !== 'guest') return err('NOT_GUEST')
      if (entry.status !== 'confirmed') return err('NOT_CONFIRMED')
      const match = matchById.get(entry.matchId)
      if (!match) return err('NOT_FOUND')
      if (match.status === 'cancelled') return err('MATCH_CANCELLED')
      if (seenMatches.has(match.id)) return err('MEMBER_ALREADY_IN_MATCH')
      seenMatches.add(match.id)
      const [existing] = await tx.select({ id: entries.id }).from(entries)
        .where(and(eq(entries.matchId, match.id), eq(entries.memberId, memberId))).limit(1)
      if (existing) return err('MEMBER_ALREADY_IN_MATCH')
    }

    const updatedEntries: Entry[] = []
    for (const id of ids) {
      const entry = entryById.get(id)!
      const [updated] = await tx.update(entries).set({
        kind: 'member', memberId, guestName: null, hostMemberId: null, updatedAt: now,
      }).where(eq(entries.id, id)).returning()
      updatedEntries.push(updated)
      await writeAudit(tx, {
        actorId, action: 'entry.convert_to_member', entity: 'entry', entityId: String(id),
        detail: { guestName: entry.guestName, hostMemberId: entry.hostMemberId, matchId: entry.matchId },
        createdAt: now,
      })
    }

    let chargesCreated = 0
    for (const match of lockedMatches) {
      if (match.status !== 'locked' && match.status !== 'played') continue
      await chargeAddedMember(tx, match, memberId, now)
      chargesCreated++
    }

    let transferredGuestPayments = 0
    for (const entry of updatedEntries) {
      const money = await tx.select().from(guestPayments).where(eq(guestPayments.entryId, entry.id))
        .orderBy(asc(guestPayments.id))
      const refundedIds = new Set(money
        .filter(row => row.kind === 'refund' && row.refundOfId !== null)
        .map(row => row.refundOfId))
      const match = matchById.get(entry.matchId)!
      const month = billingMonthOf(match.kickoffAt)

      for (const original of money) {
        if (original.kind !== 'payment' || refundedIds.has(original.id)) continue
        const refund = await insertGuestRefund(tx, original, { actorId, now, note: 'Converted to member' })
        if (!refund.ok) throw new Error(`Cannot refund guest payment ${original.id}: ${refund.code}`)

        const note = `Converted guest payment #${original.id}${original.note ? `: ${original.note}` : ''}`.slice(0, 255)
        const [payment] = await tx.insert(payments).values({
          memberId, amountAgorot: original.amountAgorot, paidAt: original.paidAt, method: 'other',
          note, recordedBy: actorId, createdAt: now,
        }).returning()

        const [debt] = await tx.select({ total: sum(charges.amountAgorot) }).from(charges)
          .where(and(
            eq(charges.memberId, memberId), eq(charges.billingMonth, month), eq(charges.status, 'charged'),
          ))
        const [credited] = await tx.select({ total: sum(paymentAllocations.amountAgorot) })
          .from(paymentAllocations).innerJoin(payments, eq(payments.id, paymentAllocations.paymentId))
          .where(and(eq(payments.memberId, memberId), eq(paymentAllocations.billingMonth, month)))
        const outstanding = Math.max(0, Number(debt?.total ?? 0) - Number(credited?.total ?? 0))
        const allocated = Math.min(original.amountAgorot, outstanding)
        if (allocated > 0) {
          await tx.insert(paymentAllocations).values({
            paymentId: payment.id, billingMonth: month, amountAgorot: allocated, createdAt: now,
          })
        }
        if (allocated < original.amountAgorot) await allocateAvailableCredit(tx, memberId, now)
        await writeAudit(tx, {
          actorId, action: 'payment.record', entity: 'payment', entityId: String(payment.id), createdAt: now,
        })
        transferredGuestPayments++
      }
    }

    return ok({ entries: updatedEntries, chargesCreated, transferredGuestPayments })
  })
}

export async function cancelMatch(
  db: Db, input: { actorId: string; matchId: number; now: Date; reason: string },
): Promise<Result<Match, 'FORBIDDEN' | 'NOT_FOUND' | 'ALREADY_CANCELLED' | 'MATCH_FINISHED' | 'INVALID_REASON'>> {
  const { actorId, matchId, now } = input
  return db.transaction(async tx => {
    const match = await lockMatch(tx, matchId)
    if (!await lockAdminActor(tx, actorId)) return err('FORBIDDEN')
    const reason = input.reason.trim()
    if (!isValidReason(reason)) return err('INVALID_REASON')
    if (!match) return err('NOT_FOUND')
    if (match.status === 'played') return err('MATCH_FINISHED')
    if (match.status === 'cancelled') return err('ALREADY_CANCELLED')

    const update = { status: 'cancelled', updatedAt: now } as const
    await tx.update(matches).set(update).where(eq(matches.id, matchId))
    const matchEntries = eq(entries.matchId, matchId)
    await tx.update(entries).set({ status: 'expired', updatedAt: now })
      .where(and(matchEntries, inArray(entries.status, ['queued', 'offered'])))

    if (match.status === 'scheduled') {
      await tx.update(entries).set({ status: 'removed', updatedAt: now }).where(and(matchEntries, eq(entries.status, 'confirmed')))
    } else {
      await tx.update(charges).set({ status: 'waived', waivedBy: actorId, waiveReason: reason, updatedAt: now })
        .where(and(eq(charges.matchId, matchId), eq(charges.status, 'charged')))
    }

    // Serialize the ledger read and reversals with guest records/refunds from other admins.
    const guests = await tx.select({ id: entries.id }).from(entries)
      .where(and(matchEntries, eq(entries.kind, 'guest'))).orderBy(entries.id).for('update')
    if (guests.length > 0) {
      const originals = await tx.select().from(guestPayments).where(and(
        eq(guestPayments.kind, 'payment'), inArray(guestPayments.entryId, guests.map(guest => guest.id)),
      ))
      for (const original of originals) {
        const result = await insertGuestRefund(tx, original, { actorId, now, note: reason })
        if (!result.ok && result.code !== 'ALREADY_REFUNDED') {
          throw new Error(`Cannot reverse guest payment ${original.id}: ${result.code}`)
        }
      }
    }

    await writeAudit(tx, {
      actorId, action: 'match.cancel', entity: 'match', entityId: String(matchId), detail: { reason }, createdAt: now,
    })
    return ok({ ...match, ...update })
  }, { isolationLevel: 'read committed' })
}

export async function setMonthlyExpense(
  db: Db, { actorId, month, fieldCostAgorot }: { actorId: string; month: string; fieldCostAgorot: number },
): Promise<Result<Expense, 'FORBIDDEN' | 'INVALID_AMOUNT'>> {
  return db.transaction(async tx => {
    if (!await lockAdminActor(tx, actorId)) return err('FORBIDDEN')
    if (!isMonth(month) || !Number.isInteger(fieldCostAgorot) || fieldCostAgorot < 0 || fieldCostAgorot > 2147483647)
      return err('INVALID_AMOUNT')
    const values = { fieldCostAgorot, updatedBy: actorId }
    await tx.insert(expenses).values({ billingMonth: month, ...values })
      .onConflictDoUpdate({ target: expenses.billingMonth, set: values })
    const [expense] = await tx.select().from(expenses).where(eq(expenses.billingMonth, month))
    await writeAudit(tx, { actorId, action: 'expense.set', entity: 'expense', entityId: month, detail: { fieldCostAgorot } })
    return ok(expense)
  })
}
