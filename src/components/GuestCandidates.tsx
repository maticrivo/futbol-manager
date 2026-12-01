import { getTranslations } from 'next-intl/server'
import type { GuestCandidateView } from '@/domain/guestCandidates'
import MatchActionForm from './MatchActionForm'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Icon } from '@/components/ui/icons'

type StatusKey = 'pending' | 'approved' | 'onRoster' | 'onWaitlist' | 'rejected' | 'withdrawn'

function statusOf(candidate: GuestCandidateView): StatusKey {
  if (candidate.status === 'pending') return 'pending'
  if (candidate.status === 'rejected') return 'rejected'
  if (candidate.status === 'withdrawn') return 'withdrawn'
  if (candidate.entryStatus === 'confirmed') return 'onRoster'
  if (candidate.entryStatus === 'queued') return 'onWaitlist'
  return 'approved'
}

const badgeVariant = {
  pending: 'warning',
  approved: 'success',
  onRoster: 'success',
  onWaitlist: 'neutral',
  rejected: 'danger',
  withdrawn: 'secondary',
} as const

export default async function GuestCandidates({
  matchId, candidates, canPropose, withdrawable,
}: {
  matchId: number
  candidates: GuestCandidateView[]
  canPropose: boolean
  withdrawable: boolean
}) {
  const t = await getTranslations('match')
  return (
    <Card className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-ink flex items-center gap-2">
          <Icon name="user-plus" size={18} className="text-primary" />
          {t('candidates.title')}
        </h2>
        <p className="text-sm text-muted">{t('candidates.hint')}</p>
      </div>
      {canPropose && <MatchActionForm intent="proposeCandidate" matchId={matchId} />}
      {candidates.length === 0 ? (
        <p className="text-sm text-muted py-2">{t('candidates.empty')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {candidates.map(candidate => {
            const status = statusOf(candidate)
            return (
              <li key={candidate.id} className="py-2.5 flex items-center justify-between gap-3 text-sm text-ink">
                <span className="font-medium"><bdi>{candidate.guestName}</bdi></span>
                <div className="flex items-center gap-2">
                  <Badge variant={badgeVariant[status]} size="sm">
                    {t(`candidates.status.${status}`)}
                  </Badge>
                  {candidate.status === 'pending' && withdrawable && (
                    <MatchActionForm intent="withdrawCandidate" matchId={matchId} candidateId={candidate.id} />
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
