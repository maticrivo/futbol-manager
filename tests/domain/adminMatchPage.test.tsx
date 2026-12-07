import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bagDuties, entries, guestCandidates, matches } from '@/db/schema'
import { eq } from 'drizzle-orm'
import { getLocale } from 'next-intl/server'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { formatMatchDate } from '@/lib/time'
import { requireAdmin } from '@/lib/auth'
import { resetDb, testDb } from '../db'
import { stubImsFetch } from '../helpers/ims'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'admin.example', 'x-forwarded-proto': 'https' })),
}))
vi.mock('next/navigation', () => ({ notFound: vi.fn(), redirect: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
// The admin forms are covered elsewhere; this test is about the response lists.
for (const form of ['CancelMatchForm', 'CopyMessage', 'GuestPayments']) {
  vi.doMock(`@/components/${form}`, () => ({ default: () => null }))
}

let rosterProps: Record<string, unknown> | null = null
vi.doMock('@/components/AdminRoster', () => ({
  default: (props: Record<string, unknown>) => {
    rosterProps = props
    return null
  },
}))

let editFormProps: Record<string, unknown> | null = null
vi.doMock('@/components/EditMatchForm', () => ({
  default: (props: Record<string, unknown>) => {
    editFormProps = props
    return null
  },
}))

let bagFormProps: Record<string, unknown> | null = null
vi.doMock('@/components/BagDutyForm', () => ({
  default: (props: Record<string, unknown>) => {
    bagFormProps = props
    return null
  },
}))

let candidateProps: Record<string, unknown> | null = null
vi.doMock('@/components/AdminGuestCandidates', () => ({
  default: (props: Record<string, unknown>) => {
    candidateProps = props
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

// The page has async server components, which the synchronous renderer cannot wait for.
async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

const open = new Date('2027-03-27T10:00:00Z')

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  bagFormProps = null
  candidateProps = null
  copyProps = []
  editFormProps = null
  rosterProps = null
  stubImsFetch()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(open)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('hints the global bag draw time even when the match has an override', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await testDb.update(matches).set({ bagDrawAt: new Date('2027-03-30T06:00:00Z') }).where(eq(matches.id, match.id))
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  const globalDefault = formatMatchDate(new Date(match.kickoffAt.getTime() - 60 * 60_000), 'en')
  expect(editFormProps?.bagDrawHint).toBe(globalDefault)
})

it('passes every candidate and gates decisions by phase', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: ben } = await createMember(testDb, { name: 'Ben' })
  await testDb.insert(guestCandidates).values([
    { matchId: match.id, proposerMemberId: ana.id, guestName: 'Dani' },
    { matchId: match.id, proposerMemberId: ben.id, guestName: 'Eli' },
  ])
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const renderPage = async () => renderHtml(await AdminMatchPage({
    params: Promise.resolve({ id: String(match.id) }),
  }))

  vi.setSystemTime(open)
  await renderPage()
  expect(candidateProps).toMatchObject({ approvalsOpen: false, locked: false })
  expect((candidateProps?.rows as { guestName: string }[]).map(r => r.guestName))
    .toEqual(['Dani', 'Eli'])

  vi.setSystemTime(new Date('2027-03-29T11:00:00Z'))
  await renderPage()
  expect(candidateProps).toMatchObject({ approvalsOpen: true, locked: false })

  vi.setSystemTime(new Date('2027-03-30T12:00:00Z'))
  await renderPage()
  expect(candidateProps).toMatchObject({ locked: true })
})

it('lists who is not going and who has not answered', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await createMember(testDb, { name: 'Nadia Unanswered' })
  const out = (await createMember(testDb, { name: 'Diego Declined' })).member
  await testDb.insert(entries).values({ matchId: match.id, memberId: out.id, kind: 'member', status: 'declined' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const html = await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))
  expect(html).toContain('Diego Declined')
  expect(html).toContain('Nadia Unanswered')
})

it('passes the previous taker as the current holder to the bag card', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: holder.id, assignedAt: previous.kickoffAt,
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))
  expect(bagFormProps?.holder).toEqual({ memberId: holder.id, name: 'Holder', nickname: null })
})

it('offers a copyable roster message with the bag lines', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const ana = (await createMember(testDb, { name: 'Ana' })).member
  const beto = (await createMember(testDb, { name: 'Beto' })).member
  const caro = (await createMember(testDb, { name: 'Caro' })).member
  await testDb.insert(entries).values([
    { matchId: match.id, memberId: ana.id, kind: 'member', status: 'confirmed' },
    { matchId: match.id, memberId: beto.id, kind: 'member', status: 'confirmed' },
  ])
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: caro.id, actualMemberId: caro.id, assignedAt: previous.kickoffAt,
  })
  await testDb.insert(bagDuties).values({
    matchId: match.id, assignedMemberId: ana.id, backupMemberId: beto.id, assignedAt: match.lockAt,
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const html = await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  expect(html).toContain('Roster for')
  expect(html).toContain('1. Ana')
  expect(html).toContain('2. Beto')
  expect(html).toContain('Takes the bag: Ana')
  expect(html).toContain('Backup: Beto')
  expect(html).toContain('Currently has the bag: Caro')
  expect(html).toContain('https://admin.example/')
})

it('does not pass a stale holder once the match has started', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const caro = (await createMember(testDb, { name: 'Caro' })).member
  const ana = (await createMember(testDb, { name: 'Ana' })).member
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: caro.id, assignedAt: previous.kickoffAt,
  })
  await testDb.insert(bagDuties).values({
    matchId: match.id, assignedMemberId: ana.id, actualMemberId: ana.id,
    assignedAt: match.lockAt, recordedAt: match.kickoffAt,
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  vi.setSystemTime(new Date('2027-03-30T18:00:00Z'))

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const html = await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))
  expect(bagFormProps?.holder).toBeNull()
  expect(html).not.toContain('Currently has the bag')
})

it('passes sign-up and roster copy in all three languages', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  expect(copyProps).toHaveLength(2)
  expect(copyProps.map(copy => Object.keys(copy.variants).sort()))
    .toEqual([['en', 'es', 'he'], ['en', 'es', 'he']])
  expect(copyProps.map(copy => copy.defaultLocale)).toEqual(['en', 'en'])
  expect(copyProps[0].variants.en).toContain('Sign-up is open!')
  expect(copyProps[0].variants.he).toContain('ההרשמה')
  expect(copyProps[0].variants.es).toContain('Inscripciones')
  expect(copyProps[1].variants.en).toContain('Roster for')
  expect(copyProps[1].variants.he).toContain('הסגל')
  expect(copyProps[1].variants.es).toContain('Lista para')
  expect(copyProps[0].variants.he).toContain(formatMatchDate(match.kickoffAt, 'he'))
  expect(copyProps[1].variants.es).toContain(formatMatchDate(match.kickoffAt, 'es'))
  expect(formatMatchDate(match.kickoffAt, 'en')).not.toBe(formatMatchDate(match.kickoffAt, 'he'))
})

it('passes nicknames, attendance and no member charges to the roster', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const ana = (await createMember(testDb, { name: 'Ana', nickname: 'Ani' })).member
  await testDb.insert(entries).values({ matchId: match.id, memberId: ana.id, kind: 'member', status: 'confirmed' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  const rows = rosterProps?.rows as { name: string; attended: boolean | null; charge?: unknown }[]
  expect(rows[0]).toMatchObject({ name: 'Ani', attended: null })
  expect(rows[0]).not.toHaveProperty('charge')
  expect(rosterProps).toMatchObject({ attendanceDisabled: false })
})

it('hides both copy cards once the match is played', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))
  expect(copyProps).toHaveLength(0)
})

it('uses the signed-in user locale as the copy default', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  vi.mocked(getLocale).mockResolvedValueOnce('es')

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  expect(copyProps.map(copy => copy.defaultLocale)).toEqual(['es', 'es'])
})

it('shows which forecast point the venue link resolves to', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const render = async () => renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  expect(await render()).toContain('data-weather-location="16"')

  await testDb.update(matches).set({ venueUrl: 'https://maps.google.com/?q=Nowhere' }).where(eq(matches.id, match.id))
  const html = await render()
  expect(html).toContain('data-weather-location=""')
  expect(html).toContain('notFound')
})
