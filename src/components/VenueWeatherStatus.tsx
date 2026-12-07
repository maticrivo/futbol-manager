import { getLocale, getTranslations } from 'next-intl/server'
import { locateVenue } from '@/domain/weather'
import { Icon } from '@/components/ui/icons'

/** Admin hint: which IMS forecast point the match's venue link resolves to. */
export default async function VenueWeatherStatus({ venueUrl }: { venueUrl: string | null }) {
  const locale = await getLocale()
  const [located, t] = await Promise.all([locateVenue(venueUrl, locale), getTranslations('admin.match.weather')])
  const km = located ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(located.km) : ''

  return (
    <p className="flex items-center gap-2 text-sm text-muted" data-weather-location={located?.location.lid ?? ''}>
      <Icon name="cloud-rain" size={16} />
      <span className="font-medium text-ink">{t('label')}:</span>
      {located
        ? <bdi>{t('found', { location: located.location.name, km })}</bdi>
        : <span className="text-warning">{t('notFound')}</span>}
    </p>
  )
}
