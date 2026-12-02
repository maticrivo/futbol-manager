import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { getDb } from '@/db'
import { listPastMatches } from '@/domain/matches'
import { phaseAt } from '@/domain/matchView'
import { requireAdmin } from '@/lib/auth'
import { formatMatchHistoryDate } from '@/lib/time'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'

export default async function AdminMatchesPage() {
  await requireAdmin()
  const db = getDb()
  const now = new Date()

  const [pastMatches, locale, t, tm] = await Promise.all([
    listPastMatches(db, now),
    getLocale(),
    getTranslations('admin'),
    getTranslations('match'),
  ])

  return (
    <div className="space-y-6">
      <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">{t('matches.title')}</h1>

      {pastMatches.length === 0 ? (
        <EmptyState icon="calendar" title={t('matches.empty')} />
      ) : (
        <Card variant="default" padding="lg" className="space-y-3">
          <ul className="space-y-3">
            {pastMatches.map((match) => {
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
                      <bdi>{match.venue || tm('venueTbd')}</bdi>
                    </p>
                    <Badge variant={phase === 'cancelled' ? 'danger' : 'secondary'}>
                      {tm(`phase.${phase}`)}
                    </Badge>
                  </div>
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/admin/matches/${match.id}`}>{t('dashboard.manageMatch')}</Link>
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </div>
  )
}
