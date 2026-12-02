import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { getDb } from '@/db'
import { listPastMatches, listUpcomingMatches, type Match } from '@/domain/matches'
import { phaseAt, type MatchPhase } from '@/domain/matchView'
import { requireAdmin } from '@/lib/auth'
import { formatMatchHistoryDate } from '@/lib/time'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'

function MatchSection({
  title,
  emptyLabel,
  matches,
  now,
  locale,
  venueTbd,
  manageLabel,
  phaseLabel,
}: {
  title: string
  emptyLabel: string
  matches: Match[]
  now: Date
  locale: string
  venueTbd: string
  manageLabel: string
  phaseLabel: (phase: MatchPhase) => string
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      {matches.length === 0 ? (
        <EmptyState icon="calendar" title={emptyLabel} />
      ) : (
        <Card variant="default" padding="lg" className="space-y-3">
          <ul className="space-y-3">
            {matches.map((match) => {
              const phase = phaseAt(match, now)
              return (
                <li
                  key={match.id}
                  className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line bg-surface p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <p className="text-lg font-semibold text-ink">
                      <time dateTime={match.kickoffAt.toISOString()}>{formatMatchHistoryDate(match.kickoffAt, locale)}</time>
                    </p>
                    <p className="text-sm font-medium text-muted">
                      <bdi>{match.venue || venueTbd}</bdi>
                    </p>
                    <Badge variant={phase === 'cancelled' ? 'danger' : 'secondary'}>
                      {phaseLabel(phase)}
                    </Badge>
                  </div>
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/admin/matches/${match.id}`}>{manageLabel}</Link>
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </section>
  )
}

export default async function AdminMatchesPage() {
  await requireAdmin()
  const db = getDb()
  const now = new Date()

  const [upcomingMatches, pastMatches, locale, t, tm] = await Promise.all([
    listUpcomingMatches(db, now),
    listPastMatches(db, now),
    getLocale(),
    getTranslations('admin'),
    getTranslations('match'),
  ])

  const phaseLabel = (phase: MatchPhase) => tm(`phase.${phase}`)

  return (
    <div className="space-y-6">
      <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">{t('nav.matches')}</h1>

      <MatchSection
        title={t('matches.upcomingTitle')}
        emptyLabel={t('matches.upcomingEmpty')}
        matches={upcomingMatches}
        now={now}
        locale={locale}
        venueTbd={tm('venueTbd')}
        manageLabel={t('dashboard.manageMatch')}
        phaseLabel={phaseLabel}
      />

      <MatchSection
        title={t('matches.title')}
        emptyLabel={t('matches.empty')}
        matches={pastMatches}
        now={now}
        locale={locale}
        venueTbd={tm('venueTbd')}
        manageLabel={t('dashboard.manageMatch')}
        phaseLabel={phaseLabel}
      />
    </div>
  )
}
