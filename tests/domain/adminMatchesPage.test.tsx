import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { matches } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { formatMatchHistoryDate } from '@/lib/time'
import { requireAdmin } from '@/lib/auth'
import { resetDb, testDb } from '../db'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-04-07T10:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

it('lists upcoming matches above past matches newest first with a link to each match', async () => {
  const older = await createMatchForDate(testDb, '2027-03-23')
  const newer = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, older.id))
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, newer.id))
  const upcoming = await createMatchForDate(testDb, '2027-04-13')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchesPage } = await import('@/app/admin/matches/page')
  const html = await renderHtml(await AdminMatchesPage())

  expect(html).toContain('matches.upcomingTitle')
  expect(html).toContain(`href="/admin/matches/${upcoming.id}"`)
  expect(html.indexOf(`href="/admin/matches/${upcoming.id}"`)).toBeLessThan(html.indexOf('matches.title'))
  expect(html).toContain(`href="/admin/matches/${older.id}"`)
  expect(html).toContain(`href="/admin/matches/${newer.id}"`)
  expect(html.indexOf(formatMatchHistoryDate(newer.kickoffAt, 'en')))
    .toBeLessThan(html.indexOf(formatMatchHistoryDate(older.kickoffAt, 'en')))
})

it('orders upcoming matches within the section soonest first', async () => {
  const later = await createMatchForDate(testDb, '2027-04-20')
  const sooner = await createMatchForDate(testDb, '2027-04-13')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchesPage } = await import('@/app/admin/matches/page')
  const html = await renderHtml(await AdminMatchesPage())

  expect(html.indexOf(`href="/admin/matches/${sooner.id}"`))
    .toBeLessThan(html.indexOf(`href="/admin/matches/${later.id}"`))
})

it('shows the upcoming empty state when only past matches exist', async () => {
  const past = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, past.id))
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchesPage } = await import('@/app/admin/matches/page')
  const html = await renderHtml(await AdminMatchesPage())

  expect(html).toContain('matches.upcomingEmpty')
  expect(html.indexOf('matches.upcomingEmpty')).toBeLessThan(html.indexOf('matches.title'))
  expect(html).toContain(`href="/admin/matches/${past.id}"`)
})

it('shows the empty state when nothing has been played', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchesPage } = await import('@/app/admin/matches/page')
  const html = await renderHtml(await AdminMatchesPage())

  expect(html).toContain('matches.empty')
  expect(html).not.toContain('href="/admin/matches/')
})
