import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import BalanceTable, { type BalanceRow } from '@/components/BalanceTable'

vi.mock('@/app/actions/admin', () => ({
  recordPaymentAction: vi.fn(),
  restoreChargeAction: vi.fn(),
  sendReminderAction: vi.fn(),
  waiveChargeAction: vi.fn(),
}))
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))

function row(charges: BalanceRow['charges']): BalanceRow {
  return {
    id: 'm1',
    name: 'Ani',
    balanceAgorot: 3500,
    balanceLabel: '₪35.00',
    credit: false,
    charges,
  }
}

it('shows a waive control for a charged row and a restore control for a waived row', () => {
  const html = renderToStaticMarkup(
    <BalanceTable rows={[row([
      { id: 1, matchId: 10, amountLabel: '₪35.00', matchLabel: 'Tue, 16 Mar, 20:00', status: 'charged' },
      { id: 2, matchId: 11, amountLabel: '₪35.00', matchLabel: 'Tue, 23 Mar, 20:00', status: 'waived' },
    ])]} />,
  )

  expect(html).toContain('admin.money.charges')
  expect(html).toContain('admin.match.roster.waive')
  expect(html).toContain('admin.match.roster.restore')
  expect(html).toContain('admin.match.roster.waived')
  expect(html).toContain('name="reason"')
  expect(html).toContain('name="chargeId"')
})

it('records the Mark paid button as a paybox payment', () => {
  const html = renderToStaticMarkup(<BalanceTable rows={[row([])]} />)
  expect(html).toContain('name="method" value="paybox"')
  expect(html).not.toContain('name="method" value="cash"')
})
