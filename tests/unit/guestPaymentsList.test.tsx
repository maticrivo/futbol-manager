import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import GuestPaymentsList from '@/components/GuestPaymentsList'
import type { MonthlyGuestEntry } from '@/domain/billing'

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async (namespace: string) => (key: string) => `${namespace}.${key}`),
}))

const base = {
  entryId: 1, hostMemberId: 'h1', hostName: 'Host Nick', matchId: 1,
  matchDate: '2027-03-16', kickoffAt: new Date('2027-03-16T18:00:00Z'),
}
const guests: MonthlyGuestEntry[] = [
  { ...base, guestName: 'Paid Guest', status: 'paid', paidAgorot: 3500, refundedAgorot: null },
  { ...base, entryId: 2, guestName: 'Refunded Guest', status: 'refunded', paidAgorot: null, refundedAgorot: 4000 },
  { ...base, entryId: 3, guestName: 'Unpaid Guest', status: 'unpaid', paidAgorot: null, refundedAgorot: null },
]

it('shows host and total in admin mode', async () => {
  const html = renderToStaticMarkup(await GuestPaymentsList({ guests, locale: 'en', mode: 'admin', totalAgorot: 3500 }))
  expect(html).toContain('guests.title')
  expect(html).toContain('Host Nick')
  expect(html).toContain('Paid Guest')
  expect(html).toContain('guests.refunded')
  expect(html).toContain('₪40')
  expect(html).toContain('guests.notPaid')
  expect(html).toContain('₪35')
  expect(html).toContain('guests.total')
})

it('hides host and total in member mode', async () => {
  const html = renderToStaticMarkup(await GuestPaymentsList({ guests, locale: 'en', mode: 'member' }))
  expect(html).toContain('guests.mineTitle')
  expect(html).toContain('Paid Guest')
  expect(html).not.toContain('Host Nick')
  expect(html).not.toContain('guests.total')
})

it('shows the empty message when admin has no guests', async () => {
  const html = renderToStaticMarkup(await GuestPaymentsList({ guests: [], locale: 'en', mode: 'admin' }))
  expect(html).toContain('guests.empty')
})
