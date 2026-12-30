import { getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import BillTable, { type BillChargeRow, type BillPaymentRow } from '@/components/BillTable'
import GuestPaymentsList from '@/components/GuestPaymentsList'
import { getDb } from '@/db'
import { listMonthlyGuestEntries, listPreviousMonthBalances, memberBalance, memberBill } from '@/domain/billing'
import { getSettings } from '@/domain/matches'
import { requireMember } from '@/lib/auth'
import { billingMonthOf, formatMoney } from '@/lib/time'
import { PageHeader } from '@/components/ui/PageHeader'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'

export default async function BillPage() {
  const member = await requireMember()
  const db = getDb()
  const now = new Date()
  const month = billingMonthOf(now)
  const [bill, balance, settings, t, guests, previousBalances] = await Promise.all([
    memberBill(db, member.id, month),
    memberBalance(db, member.id),
    getSettings(db),
    getTranslations('bill'),
    listMonthlyGuestEntries(db, month, { hostMemberId: member.id }),
    listPreviousMonthBalances(db, member.id, month),
  ])

  const chargeRows: BillChargeRow[] = bill.charges.map(({ id, matchDate, kickoffAt, amountAgorot, status }) => ({
    id, matchDate, kickoffAt: kickoffAt.toISOString(), amountAgorot, waived: status !== 'charged',
  }))
  const paymentRows: BillPaymentRow[] = bill.allocations.map(({ payment, amountAgorot }) => ({
    id: payment.id, paidAt: payment.paidAt.toISOString(), method: payment.method, amountAgorot, note: payment.note,
  }))
  const bidi = (chunks: ReactNode) => <bdi>{chunks}</bdi>
  const previousBalanceAgorot = previousBalances.reduce((total, row) => total + row.amountAgorot, 0)
  const totalDueAgorot = bill.dueAgorot + previousBalanceAgorot
  const guestsDueAgorot = guests.reduce((total, guest) =>
    guest.matchStatus !== 'cancelled' && guest.status !== 'paid' ? total + guest.matchCostAgorot : total, 0)
  const totalIncludingGuestsAgorot = totalDueAgorot + guestsDueAgorot

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8 pb-28 md:pb-8 text-start">
      <PageHeader title={t('title')} subtitle={t.rich('month', { month, bidi })} />
      <Card className="space-y-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-medium text-muted">{t('charges')}</span>
          {totalDueAgorot <= 0 ? (
            <Badge variant="success">{t('settled')}</Badge>
          ) : (
            <Badge variant="warning">
              {t.rich('due', { amount: formatMoney(totalDueAgorot, member.locale), bidi })}
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-line">
          <div className="text-2xl font-bold text-ink">
            {totalDueAgorot <= 0
              ? t('settled')
              : t.rich('due', { amount: formatMoney(totalDueAgorot, member.locale), bidi })}
          </div>
          <div className="text-sm text-muted">
            {balance.balanceAgorot < 0
              ? t.rich('credit', { amount: formatMoney(Math.abs(balance.balanceAgorot), member.locale), bidi })
              : t.rich('balance', { amount: formatMoney(balance.balanceAgorot, member.locale), bidi })}
          </div>
        </div>
        {previousBalances.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-line">
            <p className="text-sm font-medium text-ink">
              {t.rich('previousBalance', { amount: formatMoney(previousBalanceAgorot, member.locale), bidi })}
            </p>
            <ul className="space-y-1 text-sm text-muted">
              {previousBalances.map(row => (
                <li key={row.billingMonth} className="flex flex-wrap items-center justify-between gap-2">
                  <bdi>{row.billingMonth}</bdi>
                  <bdi className="font-medium text-ink">{formatMoney(row.amountAgorot, member.locale)}</bdi>
                </li>
              ))}
            </ul>
          </div>
        )}
        {guests.length > 0 && (
          <p className="pt-2 border-t border-line text-sm text-muted">
            {t.rich('includingGuests', {
              amount: formatMoney(totalIncludingGuestsAgorot, member.locale),
              bidi,
            })}
          </p>
        )}
        {totalDueAgorot > 0 && settings.payboxUrl !== '' && (
          <div className="pt-2">
            <Button asChild className="w-full sm:w-auto">
              <a href={settings.payboxUrl} target="_blank" rel="noopener noreferrer">
                {t('payOnPaybox')}
              </a>
            </Button>
          </div>
        )}
      </Card>
      <BillTable charges={chargeRows} payments={paymentRows} moneyLocale={member.locale} />
      {guests.length > 0 && (
        <GuestPaymentsList guests={guests} locale={member.locale} mode="member" />
      )}
    </main>
  )
}
