import { getLocale, getTranslations } from 'next-intl/server'
import { locateVenue } from '@/domain/weather'
import { Icon } from '@/components/ui/icons'

/** Admin hint: which IMS forecast point the match's venue link resolves to. */
export default async function VenueWeatherStatus({ venueUrl, now }: { venueUrl: string | null; now: Date }) {
  const locale = await getLocale()
  const [located, t] = await Promise.all([locateVenue(venueUrl, locale, now), getTranslations('admin.match.weather')])

  return (
    <p
      className="flex items-center gap-2 text-sm text-muted"
      data-weather-location={located.status === 'found' ? located.location.lid : located.status}
    >
      <Icon name="cloud-rain" size={16} />
      <span className="font-medium text-ink">{t('label')}:</span>
      {located.status === 'found' && (
        <bdi>{t('found', {
          location: located.location.name,
          km: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(located.km),
        })}</bdi>
      )}
      {located.status === 'notFound' && <span className="text-warning">{t('notFound')}</span>}
      {located.status === 'unavailable' && <span>{t('unavailable')}</span>}
    </p>
  )
}
