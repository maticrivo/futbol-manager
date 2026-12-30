import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { beforeEach, expect, it, vi } from 'vitest'
import { getLocale } from 'next-intl/server'
import { charges, entries } from '@/db/schema'
import { createMember } from '@/domain/members'
import { createMatchForDate } from '@/domain/matches'
import { recordPayment } from '@/domain/billing'
import { requireAdmin } from '@/lib/auth'
import { formatMatchDate, formatMoney } from '@/lib/time'
import { resetDb, testDb } from '../db'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'admin.example', 'x-forwarded-proto': 'https' })),
}))
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
vi.doMock('@/components/MoneySummary', () => ({ default: () => null }))
let balanceRows: {
  name: string
  charges: { id: number; matchId: number; amountLabel: string; matchLabel: string; status: string }[]
}[] = []
vi.doMock('@/components/BalanceTable', () => ({
  default: (props: { rows: typeof balanceRows }) => {
    balanceRows = props.rows
    return null
  },
}))

let guestListProps: {
  guests: { guestName: string; hostName: string; status: string }[]
  mode: string
  totalAgorot?: number
} | null = null
vi.doMock('@/components/GuestPaymentsList', () => ({
  default: (props: typeof guestListProps) => {
    guestListProps = props
    return null
  },
}))

let copyProps: { variants: Record<string, string>; defaultLocale: string }[] = []
vi.doMock('@/components/LocalizedCopyMessage', () => ({
  default: (props: { variants: Record<string, string>; defaultLocale: string }) => {
    copyProps.push(props)
    return <pre>{props.variants[props.defaultLocale]}</pre>
  },
}))

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  copyProps = []
  balanceRows = []
  guestListProps = null
})

it('passes the bill copy in all three languages with the user locale as default', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(copyProps).toHaveLength(1)
  expect(Object.keys(copyProps[0].variants).sort()).toEqual(['en', 'es', 'he'])
  expect(copyProps[0].defaultLocale).toBe('en')
  expect(copyProps[0].variants.en).toContain('The monthly bill for 2027-03')
  expect(copyProps[0].variants.he).toContain('החשבון החודשי')
  expect(copyProps[0].variants.es).toContain('La cuenta mensual')
})

it('uses the signed-in user locale as the copy default', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  vi.mocked(getLocale).mockResolvedValueOnce('he')

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(copyProps[0].defaultLocale).toBe('he')
})

it('shows nicknames in the member balance rows', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await createMember(testDb, { name: 'Ana', nickname: 'Ani' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(balanceRows.map(row => row.name)).toContain('Ani')
  expect(balanceRows.map(row => row.name)).not.toContain('Ana')
})

it('falls back to the real name when the nickname is only whitespace', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await createMember(testDb, { name: 'Bea', nickname: '   ' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(balanceRows.map(row => row.name)).toContain('Bea')
  expect(balanceRows.map(row => row.name)).not.toContain('   ')
})

it('passes each member’s monthly charges to the balance table', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const ana = (await createMember(testDb, { name: 'Ana' })).member
  const match = await createMatchForDate(testDb, '2027-03-16')
  await testDb.insert(charges).values({
    matchId: match.id, memberId: ana.id, billingMonth: '2027-03', amountAgorot: 3500,
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  const anaRow = balanceRows.find(row => row.name === 'Ana')
  expect(anaRow?.charges).toHaveLength(1)
  expect(anaRow?.charges[0]).toMatchObject({
    matchId: match.id,
    amountLabel: formatMoney(3500, 'en'),
    matchLabel: formatMatchDate(match.kickoffAt, 'en'),
    status: 'charged',
  })
})

it('passes the month’s guests with their host to the guest list', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const { member: host } = await createMember(testDb, { name: 'Ana', nickname: 'Ani' })
  const match = await createMatchForDate(testDb, '2027-03-16')
  const [guest] = await testDb.insert(entries).values({
    matchId: match.id, kind: 'guest', guestName: 'Dani', hostMemberId: host.id, status: 'confirmed',
  }).returning()
  const { recordGuestPayment } = await import('@/domain/billing')
  await recordGuestPayment(testDb, { actorId: admin.id, entryId: guest.id, amountAgorot: 3500, paidAt: new Date('2027-03-16T20:00:00Z') })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(guestListProps).toMatchObject({
    mode: 'admin',
    totalAgorot: 3500,
    guests: [{ guestName: 'Dani', hostName: 'Ani', status: 'paid' }],
  })
})

it('sorts members with outstanding balances first', async () => {
  const admin = (await createMember(testDb, { name: 'Zed', role: 'admin' })).member
  const owes = (await createMember(testDb, { name: 'Yasmin' })).member
  await createMember(testDb, { name: 'Amy' })
  const credit = (await createMember(testDb, { name: 'Carl' })).member
  const match = await createMatchForDate(testDb, '2027-03-16')
  await testDb.insert(charges).values([
    { matchId: match.id, memberId: owes.id, billingMonth: '2027-03', amountAgorot: 3500 },
    { matchId: match.id, memberId: credit.id, billingMonth: '2027-03', amountAgorot: 1000 },
  ])
  await recordPayment(testDb, {
    actorId: admin.id, memberId: credit.id, amountAgorot: 2500,
    paidAt: new Date('2027-03-16T20:00:00Z'), method: 'cash',
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(balanceRows.map(row => row.name)).toEqual(['Yasmin', 'Amy', 'Zed', 'Carl'])
})
