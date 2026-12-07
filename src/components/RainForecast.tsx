import type { ReactNode } from 'react'
import { getLocale, getTranslations } from 'next-intl/server'
import { getDb } from '@/db'
import type { Match } from '@/domain/matches'
import { getMatchRainForecast } from '@/domain/weather'
import type { RainLevel } from '@/lib/rain'
import { formatTime } from '@/lib/time'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Icon } from '@/components/ui/icons'

const tone = {
  dry: 'neutral',
  drizzle: 'secondary',
  rain: 'warning',
  heavy: 'danger',
} as const satisfies Record<RainLevel, string>

/** Rain forecast for the match hours. Renders nothing when there is no forecast to show. */
export default async function RainForecast({ match, now }: { match: Match; now: Date }) {
  const locale = await getLocale()
  const [forecast, t] = await Promise.all([
    getMatchRainForecast(getDb(), match, locale, now),
    getTranslations('weather'),
  ])
  if (!forecast) return null

  const from = formatTime(forecast.from, locale)
  const to = formatTime(forecast.to, locale)
  const mm = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(forecast.peakMm)
  const bidi = (chunks: ReactNode) => <bdi>{chunks}</bdi>

  return (
    <Card padding="sm" aria-label={t('title')} data-rain-level={forecast.level}>
      <div className="flex items-start gap-3">
        <span className="p-2 bg-surface-muted rounded-[var(--radius-md)] text-primary">
          <Icon name={forecast.level === 'dry' ? 'sun' : 'cloud-rain'} size={20} />
        </span>
        <div className="min-w-0 space-y-1">
          <Badge variant={tone[forecast.level]} size="md">{t(`level.${forecast.level}`)}</Badge>
          <p className="text-sm text-ink">
            {/* Each fact stays on one line; the line wraps only between them. */}
            <span className="whitespace-nowrap">{t.rich('chance', { chance: forecast.chance, bidi })}</span>
            {forecast.peakMm > 0 && <> · <span className="whitespace-nowrap">{t.rich('peak', { mm, bidi })}</span></>}
            {' · '}<bdi dir="ltr" className="whitespace-nowrap">{from}–{to}</bdi>
          </p>
          <p className="text-xs text-muted">
            {t.rich('source', { location: forecast.locationName, time: formatTime(forecast.fetchedAt, locale), bidi })}
          </p>
        </div>
      </div>
    </Card>
  )
}
