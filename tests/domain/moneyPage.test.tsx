import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { beforeEach, expect, it, vi } from 'vitest'
import { getLocale } from 'next-intl/server'
import { createMember } from '@/domain/members'
import { requireAdmin } from '@/lib/auth'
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
let balanceRows: { name: string }[] = []
vi.doMock('@/components/BalanceTable', () => ({
  default: (props: { rows: { name: string }[] }) => {
    balanceRows = props.rows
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
