import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import MoneySummary from '@/components/MoneySummary'

vi.mock('@/app/actions/admin', () => ({ setExpenseAction: vi.fn() }))
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))

it('submits the billing month with the rent', () => {
  const html = renderToStaticMarkup(
    <MoneySummary month="2027-03" chargesAgorot={0} memberCollectedAgorot={0} guestCollectedAgorot={0}
      expenseAgorot={25000} differenceAgorot={0} outstandingAgorot={0} locale="en" />,
  )
  expect(html).toContain('name="month"')
  expect(html).toContain('value="2027-03"')
  const formStart = html.indexOf('<form')
  const formEnd = html.indexOf('</form>')
  const monthInput = html.indexOf('name="month"')
  expect(monthInput).toBeGreaterThan(formStart)
  expect(monthInput).toBeLessThan(formEnd)
})
