import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bagDuties, entries, guestCandidates, users } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember, type Member } from '@/domain/members'
import { requireMember } from '@/lib/auth'
import { resetDb, testDb } from '../db'
import { evening, imsForecast, stubImsFetch } from '../helpers/ims'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { useTranslations: () => t }
})
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))
vi.mock('@/lib/auth', () => ({ requireMember: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
// Render each action as a marker so the test can read which ones a state offers.
vi.mock('@/components/MatchActionForm', () => ({
  default: ({ intent }: { intent: string }) => <i data-intent={intent} />,
}))

import Home from '@/app/page'

// The page has async server components, which the synchronous renderer cannot wait for.
async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

const open = new Date('2027-03-27T10:00:00Z') // Saturday, signups open

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(open)
  ims = stubImsFetch(imsForecast(16, { '2027-03-30': evening(['0.00', '0.80', '1.20', '0.10'], ['30', '70', '60', '40']) }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

let ims: ReturnType<typeof stubImsFetch>

async function render(viewer: Member) {
  vi.mocked(requireMember).mockResolvedValue(viewer)
  return renderHtml(await Home())
}

function intents(html: string) {
  return [...html.matchAll(/data-intent="([a-zA-Z]+)"/g)].map(([, intent]) => intent)
}

async function scenario({ full = false, declined = true } = {}) {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const viewer = (await createMember(testDb, { name: 'Viewer' })).member
  await createMember(testDb, { name: 'Nadia Unanswered' })
  const out = (await createMember(testDb, { name: 'Diego Declined' })).member
  if (declined) {
    await testDb.insert(entries).values({ matchId: match.id, memberId: out.id, kind: 'member', status: 'declined' })
  }
  if (full) {
    const players = await testDb.insert(users)
      .values(Array.from({ length: 14 }, (_, i) => ({ name: `Player ${i}`, status: 'active' as const }))).returning()
    await testDb.insert(entries).values(players.map(p => ({
      matchId: match.id, memberId: p.id, kind: 'member' as const, status: 'confirmed' as const,
    })))
  }
  return { match, admin, viewer }
}

it('asks for a reason on the page after a withdrawal or a no, until it is answered or skipped', async () => {
  const { match, viewer } = await scenario({ declined: false })
  expect(await render(viewer)).not.toContain('withdrawReasonTitle')

  await testDb.insert(entries).values({
    matchId: match.id, memberId: viewer.id, kind: 'member', status: 'declined', withdrawReasonPending: true,
  })
  const html = await render(viewer)
  expect(html).toContain('withdrawReasonTitle')
  expect(html).toContain('withdrawReasons.sick')
})

it('shows the candidate card from signup open with only the viewer’s candidates', async () => {
  const { match, viewer } = await scenario()
  const { member: other } = await createMember(testDb, { name: 'Other' })
  await testDb.insert(guestCandidates).values([
    { matchId: match.id, proposerMemberId: viewer.id, guestName: 'My Guest' },
    { matchId: match.id, proposerMemberId: other.id, guestName: 'Other Guest' },
  ])

  const html = await render(viewer)
  expect(html).toContain('My Guest')
  expect(html).not.toContain('Other Guest')
  expect(html).toContain('candidates.title')
  expect(intents(html)).toContain('proposeCandidate')
})

it('hides the proposal form after lock but keeps the member’s candidates', async () => {
  const { match, viewer } = await scenario()
  await testDb.insert(guestCandidates).values({
    matchId: match.id, proposerMemberId: viewer.id, guestName: 'My Guest',
  })
  vi.setSystemTime(new Date('2027-03-30T12:00:00Z'))

  const html = await render(viewer)
  expect(html).not.toContain('proposeCandidate')
  expect(html).toContain('My Guest')
  expect(intents(html)).toContain('withdrawCandidate')
})

it('hides the candidate card before signup opens', async () => {
  const { viewer } = await scenario()
  vi.setSystemTime(new Date('2027-03-26T05:00:00Z'))
  expect(await render(viewer)).not.toContain('candidates.title')
})

it('shows who is not going and who has not answered to every member', async () => {
  const { admin, viewer } = await scenario()

  const asMember = await render(viewer)
  expect(asMember).toContain('Diego Declined')
  expect(asMember).toContain('Nadia Unanswered')
  expect(asMember).toMatch(/>unanswered</)

  const asAdmin = await render(admin)
  expect(asAdmin).toContain('Diego Declined')
  expect(asAdmin).toContain('Nadia Unanswered')
  expect(asAdmin).toMatch(/>unanswered</)
})

it('shows the empty not-going list while answers are open, and hides it before', async () => {
  const { viewer } = await scenario({ declined: false })
  expect(await render(viewer)).toMatch(/>notGoingEmpty</)

  vi.setSystemTime(new Date('2027-03-26T05:00:00Z')) // before signups open
  expect(await render(viewer)).not.toMatch(/>notGoing</)
})

// Document order: desktop answer actions, then the waiting-list card, then the candidate
// card, then the mobile bar. The mobile bar repeats the answer actions; on desktop,
// Join stays only in the waiting-list card.
it.each([
  ['unanswered', undefined, false, ['signup', 'decline'], [], 'proposeCandidate', ['signup', 'decline']],
  ['confirmed', 'confirmed', false, ['withdraw'], [], 'proposeCandidate', ['withdraw']],
  ['declined', 'declined', false, ['signup', 'undecided'], [], 'proposeCandidate', ['signup', 'undecided']],
  ['unanswered on a full match', undefined, true, ['decline'], ['join'], 'proposeCandidate', ['join', 'decline']],
  ['declined on a full match', 'declined', true, ['undecided'], ['join'], 'proposeCandidate', ['join', 'undecided']],
  ['queued', 'queued', true, [], ['leave'], 'proposeCandidate', []],
  ['offered', 'offered', true, [], ['claim', 'decline'], 'proposeCandidate', []],
] as const)('offers the right answers to a %s member', async (_, status, full, desktop, queue, candidate, mobile) => {
  const { match, viewer } = await scenario({ full })
  if (status) {
    await testDb.insert(entries).values({
      matchId: match.id, memberId: viewer.id, kind: 'member', status,
      ...(status === 'offered' ? { offeredAt: open, offerExpiresAt: new Date(open.getTime() + 30 * 60_000) } : {}),
    })
  }
  expect(intents(await render(viewer))).toEqual([...desktop, ...queue, candidate, ...mobile])
})

it('shows who currently has the bag from the previous match, even before the draw', async () => {
  const { viewer } = await scenario()
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: holder.id, assignedAt: previous.kickoffAt,
  })
  expect(await render(viewer)).toContain('bag.holder')
})

it('marks the bag taker and the backup in the roster', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const viewer = (await createMember(testDb, { name: 'Viewer' })).member
  const ana = (await createMember(testDb, { name: 'Ana' })).member
  const beto = (await createMember(testDb, { name: 'Beto' })).member
  await testDb.insert(entries).values([
    { matchId: match.id, memberId: ana.id, kind: 'member', status: 'confirmed' },
    { matchId: match.id, memberId: beto.id, kind: 'member', status: 'confirmed' },
  ])
  await testDb.insert(bagDuties).values({
    matchId: match.id, assignedMemberId: ana.id, backupMemberId: beto.id, assignedAt: match.lockAt,
  })

  const html = await render(viewer)
  expect(html).toContain('title="bag.takerIcon"')
  expect(html).toContain('>bag.backupIcon<')
})

it('hides the stale holder once the match has started', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const viewer = (await createMember(testDb, { name: 'Viewer' })).member
  const caro = (await createMember(testDb, { name: 'Caro' })).member
  const ana = (await createMember(testDb, { name: 'Ana' })).member
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: caro.id, assignedAt: previous.kickoffAt,
  })
  await testDb.insert(bagDuties).values({
    matchId: match.id, assignedMemberId: ana.id, actualMemberId: ana.id,
    assignedAt: match.lockAt, recordedAt: match.kickoffAt,
  })
  vi.setSystemTime(new Date('2027-03-30T18:00:00Z'))

  const html = await render(viewer)
  expect(html).not.toContain('bag.holder')
  expect(html).toContain('bag.actual')
})

it('shows the rain level for the match hours, and nothing when IMS has no forecast', async () => {
  const { viewer } = await scenario()
  const html = await render(viewer)
  expect(html).toContain('data-rain-level="rain"')
  expect(html).toContain('level.rain')

  vi.spyOn(console, 'warn').mockImplementation(() => {})
  ims.state.imsDown = true
  const without = await render(viewer)
  expect(without).not.toContain('data-rain-level')
  expect(without).toContain('Nadia Unanswered') // the rest of the page is unaffected
})

it('links an admin from the homepage match card to that match’s admin page', async () => {
  const { match, admin } = await scenario()
  const html = await render(admin)
  expect(html).toContain(`href="/admin/matches/${match.id}"`)
  expect(html).toContain('dashboard.manageMatch')
})

it('does not show the manage link to a regular member', async () => {
  const { match, viewer } = await scenario()
  const html = await render(viewer)
  expect(html).not.toContain(`href="/admin/matches/${match.id}"`)
  expect(html).not.toContain('dashboard.manageMatch')
})

it('links an admin to the admin dashboard when no match is scheduled', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const html = await render(admin)
  expect(html).toContain('href="/admin"')
  expect(html).toContain('>admin<')
})

it('does not show the admin shortcut to a regular member when no match is scheduled', async () => {
  const viewer = (await createMember(testDb, { name: 'Viewer' })).member
  expect(await render(viewer)).not.toContain('href="/admin"')
})
