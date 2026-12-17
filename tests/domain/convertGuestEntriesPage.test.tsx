import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { prerender } from 'react-dom/static'
import { eq } from 'drizzle-orm'
import { beforeEach, expect, it, vi } from 'vitest'
import { entries, matches, users } from '@/db/schema'
import ConvertGuestEntriesForm from '@/components/ConvertGuestEntriesForm'
import AdminMembers from '@/app/admin/members/page'
import AdminMemberGuestEntriesPage from '@/app/admin/members/[memberId]/guest-entries/page'
import { listConvertibleGuestEntries, recordGuestPayment } from '@/domain/billing'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { requireAdmin } from '@/lib/auth'
import { formatMatchDate } from '@/lib/time'
import { insertGuest, resetDb, testDb } from '../db'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))
vi.mock('next/navigation', () => ({ notFound: vi.fn(), redirect: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
vi.mock('@/components/AddMemberByEmailForm', () => ({ default: () => null }))
vi.mock('@/components/MemberActions', () => ({ default: () => null }))
vi.mock('@/components/MemberEditForm', () => ({ default: () => null }))
vi.mock('@/components/LinkMemberForm', () => ({ default: () => null }))

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
})

async function setupPage() {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const target = (await createMember(testDb, { name: 'Ana' })).member
  const host = (await createMember(testDb, { name: 'Host' })).member
  const first = await createMatchForDate(testDb, '2027-03-30')
  const cancelled = await createMatchForDate(testDb, '2027-04-06')
  const occupied = await createMatchForDate(testDb, '2027-04-13')
  const queued = await createMatchForDate(testDb, '2027-04-20')
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, cancelled.id))
  await testDb.insert(entries).values({
    matchId: occupied.id, kind: 'member', memberId: target.id, status: 'declined',
  })
  const now = new Date('2027-03-26T10:00:00Z')
  const paidGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: first.id, name: 'Dani', now,
  })
  const plainGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: first.id, name: 'Avi', now,
  })
  const cancelledGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: cancelled.id, name: 'Canceled', now,
  })
  const occupiedGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: occupied.id, name: 'Occupied', now,
  })
  const queuedGuest = await insertGuest(testDb, {
    hostMemberId: host.id, matchId: queued.id, name: 'Queued', now,
  })
  await testDb.update(entries).set({ status: 'queued' }).where(eq(entries.id, queuedGuest.id))
  const paid = await recordGuestPayment(testDb, {
    actorId: admin.id, entryId: paidGuest.id, amountAgorot: first.costAgorot, paidAt: now,
  })
  if (!paid.ok) throw new Error(paid.code)
  await createMember(testDb, { name: 'Disabled', status: 'disabled' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  return {
    admin, target, host, first, paidGuest, plainGuest, cancelledGuest, occupiedGuest, queuedGuest,
  }
}

it('renders only convertible guest entries with payment flag and formatted date', async () => {
  const { target, first, paidGuest, plainGuest, cancelledGuest, occupiedGuest, queuedGuest } = await setupPage()

  const html = await renderHtml(
    await AdminMemberGuestEntriesPage({ params: Promise.resolve({ memberId: target.id }) }),
  )

  expect(html).toContain('members.guestEntries.title')
  expect(html).toContain('members.guestEntries.forMember')
  expect(html).toContain('members.guestEntries.hint')
  expect(html).toContain('href="/admin/members"')
  expect(html).toContain('members.guestEntries.back')
  expect(html).toContain('Ana')
  expect(html).toContain('Dani')
  expect(html).toContain('Avi')
  expect(html).toContain(`value="${paidGuest.id}"`)
  expect(html).toContain(`value="${plainGuest.id}"`)
  expect(html).toContain(formatMatchDate(first.kickoffAt, 'en'))
  expect(html).toContain('admin.members.guestEntries.paid')
  expect(html).not.toContain('Canceled')
  expect(html).not.toContain('Occupied')
  expect(html).not.toContain('Queued')
  expect(html).not.toContain(`value="${cancelledGuest.id}"`)
  expect(html).not.toContain(`value="${occupiedGuest.id}"`)
  expect(html).not.toContain(`value="${queuedGuest.id}"`)

  const rows = await listConvertibleGuestEntries(testDb, target.id)
  expect(rows).toHaveLength(2)
  expect(rows.find(row => row.entryId === paidGuest.id)?.hasActivePayment).toBe(true)
  expect(rows.find(row => row.entryId === plainGuest.id)?.hasActivePayment).toBe(false)
})

it('shows the empty state for a member with no convertible guest entries', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const empty = (await createMember(testDb, { name: 'Empty' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const html = await renderHtml(
    await AdminMemberGuestEntriesPage({ params: Promise.resolve({ memberId: empty.id }) }),
  )

  expect(html).toContain('members.guestEntries.empty')
  expect(html).not.toContain('name="entryId"')
})

it('renders the conversion form with member id, checkboxes and submit copy', () => {
  const html = renderToStaticMarkup(
    <ConvertGuestEntriesForm
      memberId="member-1"
      rows={[
        { entryId: 7, guestName: 'Dani', hostName: 'Host', matchDate: '2027-03-30', hasActivePayment: true },
        { entryId: 8, guestName: 'Avi', hostName: null, matchDate: '2027-04-06', hasActivePayment: false },
      ]}
    />,
  )

  expect(html).toContain('name="memberId"')
  expect(html).toContain('value="member-1"')
  expect(html).toContain('type="checkbox"')
  expect(html).toContain('name="entryId"')
  expect(html).toContain('value="7"')
  expect(html).toContain('value="8"')
  expect(html).toContain('admin.members.guestEntries.convert')
  expect(html).toContain('admin.members.guestEntries.paid')
  expect(html).toContain('Dani')
  expect(html).toContain('Avi')
  expect(html).not.toMatch(/\b(ml|mr|pl|pr)-/)
})

it('links active members to conversion and hides it for disabled members', async () => {
  const { target } = await setupPage()
  const html = await renderHtml(await AdminMembers())
  const disabled = (await testDb.select().from(users))
    .find(member => member.name === 'Disabled')!
  expect(target.status).toBe('active')
  expect(html).toContain(`href="/admin/members/${target.id}/guest-entries"`)
  expect(html).not.toContain(`href="/admin/members/${disabled.id}/guest-entries"`)
})
