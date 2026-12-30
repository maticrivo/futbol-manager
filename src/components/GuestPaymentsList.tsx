import { getTranslations } from 'next-intl/server'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import GuestMarkPaidForm from '@/components/GuestMarkPaidForm'
import type { MonthlyGuestEntry } from '@/domain/billing'
import { formatMatchDate, formatMoney } from '@/lib/time'

export default async function GuestPaymentsList({ guests, locale, mode, totalAgorot }: {
  guests: MonthlyGuestEntry[]
  locale: string
  mode: 'admin' | 'member'
  totalAgorot?: number
}) {
  const t = await getTranslations('guests')
  const isAdmin = mode === 'admin'

  return (
    <Card className="space-y-4 p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xl font-semibold text-ink">{isAdmin ? t('title') : t('mineTitle')}</h2>
        {isAdmin && totalAgorot !== undefined && (
          <span className="text-sm font-medium text-muted">
            {t('total')}: <bdi>{formatMoney(totalAgorot, locale)}</bdi>
          </span>
        )}
      </div>
      {isAdmin && guests.length === 0 ? (
        <p className="text-sm text-muted">{t('empty')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {guests.map(guest => (
            <li key={guest.entryId} className="space-y-1.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <bdi className="text-sm font-medium text-ink">{guest.guestName}</bdi>
                {guest.status === 'paid' ? (
                  <Badge variant="success" size="sm">
                    {t('paid')}: <bdi>{formatMoney(guest.paidAgorot ?? 0, locale)}</bdi>
                  </Badge>
                ) : guest.status === 'refunded' ? (
                  <Badge variant="secondary" size="sm">
                    {t('refunded')}: <bdi>{formatMoney(guest.refundedAgorot ?? 0, locale)}</bdi>
                  </Badge>
                ) : (
                  <Badge variant="warning" size="sm">{t('notPaid')}</Badge>
                )}
                {isAdmin && guest.status !== 'paid' && guest.matchStatus !== 'cancelled' && (
                  <GuestMarkPaidForm
                    matchId={guest.matchId}
                    entryId={guest.entryId}
                    costShekels={(guest.matchCostAgorot / 100).toFixed(2)}
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
                <bdi>
                  {t('match')}: <time dateTime={guest.kickoffAt.toISOString()}>
                    {formatMatchDate(guest.kickoffAt, locale)}
                  </time>
                </bdi>
                {isAdmin && guest.hostName && (
                  <span>{t('host')}: <bdi>{guest.hostName}</bdi></span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
