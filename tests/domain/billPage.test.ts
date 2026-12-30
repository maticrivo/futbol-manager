import { eq } from 'drizzle-orm'
import { DateTime } from 'luxon'
import { beforeEach, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { charges, entries, matches } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { recordGuestPayment, recordPayment } from '@/domain/billing'
import { updateSettings } from '@/domain/settings'
import { requireMember } from '@/lib/auth'
import { billingMonthOf, formatMoney, TZ } from '@/lib/time'
import { testDb, resetDb } from '../db'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, {
    rich: (key: string, values?: Record<string, unknown>) =>
      values?.amount ? `${key}:${String(values.amount)}` : key,
  })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('@/lib/auth', () => ({ requireMember: vi.fn() }))
vi.mock('@/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/db')>()),
  getDb: () => testDb,
}))
vi.mock('@/components/BillTable', () => ({ default: () => null }))
const guestListState = vi.hoisted(() => ({
  props: null as {
    guests: { guestName: string; status: string; paidAgorot: number | null }[]
    mode: string
    locale: string
  } | null,
}))
vi.mock('@/components/GuestPaymentsList', () => ({
  default: (props: typeof guestListState.props) => {
    guestListState.props = props
    return null
  },
}))

import BillPage from '@/app/bill/page'

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  guestListState.props = null
})

async function signInMember(chargeAgorot?: number) {
  const member = (await createMember(testDb, { name: 'Ana', email: 'ana@example.com' })).member
  if (chargeAgorot !== undefined) {
    const month = billingMonthOf(new Date())
    const match = await createMatchForDate(testDb, `${month}-15`)
    await testDb.insert(charges).values({ matchId: match.id, memberId: member.id, billingMonth: month, amountAgorot: chargeAgorot })
  }
  vi.mocked(requireMember).mockResolvedValue({ ...member, locale: 'en' } as never)
  return member
}

async function pay(memberId: string, amountAgorot: number) {
  const admin = (await createMember(testDb, { name: 'Boss', email: 'boss@example.com', role: 'admin' })).member
  const result = await recordPayment(testDb, {
    actorId: admin.id, memberId, amountAgorot, paidAt: new Date(), method: 'paybox',
  })
  expect(result.ok).toBe(true)
}

async function configurePaybox() {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await updateSettings(testDb, admin.id, { payboxUrl: 'https://link.payboxapp.com/group' })
}

it('shows the Paybox link when a balance is due and a link is configured', async () => {
  await signInMember(3500)
  await configurePaybox()

  const html = renderToStaticMarkup(await BillPage())

  expect(html).toContain('href="https://link.payboxapp.com/group"')
  expect(html).toContain('target="_blank"')
  expect(html).toContain('rel="noopener noreferrer"')
})

it('hides the Paybox link when nothing is due', async () => {
  await signInMember()
  await configurePaybox()

  const html = renderToStaticMarkup(await BillPage())

  expect(html).not.toContain('link.payboxapp.com')
})

it('hides the Paybox link when no link is configured', async () => {
  await signInMember(3500)

  const html = renderToStaticMarkup(await BillPage())

  expect(html).not.toContain('payOnPaybox')
  expect(html).not.toContain('href=""')
})

it('hides the Paybox link when the member has advance credit', async () => {
  const member = await signInMember(3500)
  await configurePaybox()
  await pay(member.id, 5000)

  const html = renderToStaticMarkup(await BillPage())

  expect(html).not.toContain('link.payboxapp.com')
})

it('hides the Paybox link when the month is exactly settled', async () => {
  const member = await signInMember(3500)
  await configurePaybox()
  await pay(member.id, 3500)

  const html = renderToStaticMarkup(await BillPage())

  expect(html).not.toContain('link.payboxapp.com')
})

it('shows only the signed-in member’s invited guests', async () => {
  const member = await signInMember()
  const other = (await createMember(testDb, { name: 'Other', email: 'other@example.com' })).member
  const admin = (await createMember(testDb, { name: 'Boss', email: 'boss@example.com', role: 'admin' })).member
  const match = await createMatchForDate(testDb, `${billingMonthOf(new Date())}-15`)
  const inserted = await testDb.insert(entries).values([
    { matchId: match.id, kind: 'guest', guestName: 'My Guest', hostMemberId: member.id, status: 'confirmed' },
    { matchId: match.id, kind: 'guest', guestName: 'Their Guest', hostMemberId: other.id, status: 'confirmed' },
  ]).returning()
  const mine = inserted[0]
  await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: mine.id, amountAgorot: 3500, paidAt: new Date(),
  })

  renderToStaticMarkup(await BillPage())

  expect(guestListState.props).toMatchObject({
    mode: 'member',
    locale: 'en',
    guests: [{ guestName: 'My Guest', status: 'paid', paidAgorot: 3500 }],
  })
  expect(guestListState.props?.guests).toHaveLength(1)
})

it('hides the guests section when the member invited no one', async () => {
  await signInMember()
  renderToStaticMarkup(await BillPage())
  expect(guestListState.props).toBeNull()
})

it('shows the total including unpaid invited guests on the bill', async () => {
  const member = await signInMember(3500)
  const other = (await createMember(testDb, { name: 'Other', email: 'other@example.com' })).member
  const match = await createMatchForDate(testDb, `${billingMonthOf(new Date())}-16`)
  await testDb.insert(entries).values([
    { matchId: match.id, kind: 'guest', guestName: 'Unpaid Guest', hostMemberId: member.id, status: 'confirmed' },
    { matchId: match.id, kind: 'guest', guestName: 'Other Guest', hostMemberId: other.id, status: 'confirmed' },
  ])

  const html = renderToStaticMarkup(await BillPage())

  expect(html).toContain('includingGuests')
  expect(html).toContain(formatMoney(3500 + match.costAgorot, 'en'))
})

it('excludes paid guests and cancelled matches from the including-guests total', async () => {
  const member = await signInMember(3500)
  const admin = (await createMember(testDb, { name: 'Boss', email: 'boss2@example.com', role: 'admin' })).member
  const paidMatch = await createMatchForDate(testDb, `${billingMonthOf(new Date())}-17`)
  const [paidGuest] = await testDb.insert(entries).values({
    matchId: paidMatch.id, kind: 'guest', guestName: 'Paid Guest', hostMemberId: member.id, status: 'confirmed',
  }).returning()
  await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: paidGuest.id, amountAgorot: paidMatch.costAgorot, paidAt: new Date(),
  })
  const cancelledMatch = await createMatchForDate(testDb, `${billingMonthOf(new Date())}-18`)
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, cancelledMatch.id))
  await testDb.insert(entries).values({
    matchId: cancelledMatch.id, kind: 'guest', guestName: 'Cancelled Guest', hostMemberId: member.id, status: 'confirmed',
  })

  const html = renderToStaticMarkup(await BillPage())

  expect(html).toContain(`includingGuests:${formatMoney(3500, 'en')}`)
  expect(html).not.toContain(formatMoney(3500 + paidMatch.costAgorot, 'en'))
})

it('shows previous balance breakdown, carries it into total due, Paybox and including guests', async () => {
  const member = await signInMember()
  await configurePaybox()
  const nowJerusalem = DateTime.fromJSDate(new Date(), { zone: TZ })
  const prevMonth = nowJerusalem.minus({ months: 1 }).toFormat('yyyy-MM')
  const curMonth = billingMonthOf(new Date())
  const prevMatch = await createMatchForDate(testDb, `${prevMonth}-15`)
  await testDb.insert(charges).values({
    matchId: prevMatch.id, memberId: member.id, billingMonth: prevMonth, amountAgorot: 4000,
  })
  const guestMatch = await createMatchForDate(testDb, `${curMonth}-16`)
  await testDb.insert(entries).values({
    matchId: guestMatch.id, kind: 'guest', guestName: 'Unpaid Guest', hostMemberId: member.id, status: 'confirmed',
  })

  const html = renderToStaticMarkup(await BillPage())

  expect(html).toContain('previousBalance')
  expect(html).toContain(prevMonth)
  expect(html).toContain(formatMoney(4000, 'en'))
  expect(html).toContain(`due:${formatMoney(4000, 'en')}`)
  expect(html).toContain(`includingGuests:${formatMoney(4000 + guestMatch.costAgorot, 'en')}`)
  expect(html).toContain('href="https://link.payboxapp.com/group"')
})

it('hides the previous balance section when there is none', async () => {
  await signInMember()
  const html = renderToStaticMarkup(await BillPage())
  expect(html).not.toContain('previousBalance')
})
