import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import GuestPayments, { type GuestPaymentRow } from '@/components/GuestPayments'

vi.mock('@/app/actions/admin', () => ({
  recordGuestPaymentAction: vi.fn(), refundGuestPaymentAction: vi.fn(),
}))
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))

function render(payments: GuestPaymentRow[]) {
  return renderToStaticMarkup(
    <GuestPayments matchId={1} costShekels="35" disabled={false}
      guests={[{ entryId: 1, name: 'Dani', hostName: null, payments }]} />,
  )
}

const active = { id: 1, kind: 'payment' as const, amount: '₪35', note: null, refunded: false }
const refunded = { ...active, id: 2, refunded: true }
const refundOnly = { id: 3, kind: 'refund' as const, amount: '-₪35', note: null, refunded: false }

it('shows the record form only when no active payment exists', () => {
  expect(render([])).toContain('admin.match.guests.record')
  expect(render([active])).not.toContain('admin.match.guests.record')
  expect(render([refunded])).toContain('admin.match.guests.record')
  expect(render([active, refunded])).not.toContain('admin.match.guests.record')
  expect(render([refundOnly])).toContain('admin.match.guests.record')
})
