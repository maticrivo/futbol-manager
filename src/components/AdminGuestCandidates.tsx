'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import {
  approveGuestCandidateAction,
  rejectGuestCandidateAction,
} from '@/app/actions/guestCandidates'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'

type CandidateStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn'
type EntryStatus =
  | 'confirmed'
  | 'queued'
  | 'offered'
  | 'withdrawn'
  | 'expired'
  | 'removed'
  | 'declined'

export type AdminCandidateRow = {
  id: number
  guestName: string
  proposerName: string | null
  proposedAt: string
  status: CandidateStatus
  entryStatus: EntryStatus | null
  decidedAt: string | null
}

const badgeVariant = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  withdrawn: 'secondary',
} as const

function ActionError({ code }: { code: string | null }) {
  const t = useTranslations()
  return (
    <div aria-live="polite" className="text-sm font-medium text-danger">
      {code !== null && (t.has('errors.' + code) ? t('errors.' + code) : t('errors.UNKNOWN'))}
    </div>
  )
}

function ApproveCandidate({
  matchId, candidateId, locked, disabled,
}: {
  matchId: number
  candidateId: number
  locked: boolean
  disabled: boolean
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(approveGuestCandidateAction, null)
  return (
    <form action={formAction} className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="candidateId" value={candidateId} />
      {locked && (
        <Field label={t('admin.match.candidates.reason')} className="flex-1">
          <input
            name="reason" dir="auto" required
            className="h-11 w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          />
        </Field>
      )}
      <Button type="submit" size="sm" disabled={disabled}>
        {t('admin.match.candidates.approve')}
      </Button>
      <ActionError code={state?.ok === false ? state.code : null} />
    </form>
  )
}

function RejectCandidate({
  matchId, candidateId, disabled,
}: {
  matchId: number
  candidateId: number
  disabled: boolean
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(rejectGuestCandidateAction, null)
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="candidateId" value={candidateId} />
      <Button type="submit" variant="dangerOutline" size="sm" disabled={disabled}>
        {t('admin.match.candidates.reject')}
      </Button>
      <ActionError code={state?.ok === false ? state.code : null} />
    </form>
  )
}

export default function AdminGuestCandidates({
  matchId, rows, approvalsOpen, approvalsOpenAt, locked, spotsLeft, finished,
}: {
  matchId: number
  rows: AdminCandidateRow[]
  approvalsOpen: boolean
  approvalsOpenAt: string
  locked: boolean
  spotsLeft: number
  finished: boolean
}) {
  const t = useTranslations()

  return (
    <Card variant="default" padding="lg" className="space-y-4">
      <h2 className="text-xl font-semibold text-ink">{t('admin.match.candidates.title')}</h2>

      {!approvalsOpen && (
        <p className="text-sm text-muted">
          {t('admin.match.candidates.approvalsOpen', { time: approvalsOpenAt })}
        </p>
      )}

      {spotsLeft === 0 && !locked && (
        <p className="text-sm text-muted">{t('admin.match.candidates.waitlistHint')}</p>
      )}

      {rows.length === 0 ? (
        <p className="text-muted">{t('admin.match.candidates.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map(row => (
            <li
              key={row.id}
              className="rounded-[var(--radius-md)] border border-line bg-surface p-4 space-y-3 shadow-subtle"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-ink"><bdi>{row.guestName}</bdi></span>
                  <Badge variant={badgeVariant[row.status]} size="sm">
                    {t(`admin.match.candidates.status.${row.status}`)}
                  </Badge>
                </div>
                <div className="space-y-1 text-xs text-muted text-end">
                  <p>
                    {t('admin.match.candidates.proposer')}: <bdi>{row.proposerName ?? '—'}</bdi>
                  </p>
                  <p>{t('admin.match.candidates.proposedAt')}: <bdi>{row.proposedAt}</bdi></p>
                  {row.decidedAt !== null && (
                    <p>{t('admin.match.candidates.decidedAt')}: <bdi>{row.decidedAt}</bdi></p>
                  )}
                </div>
              </div>

              {row.status === 'pending' && (
                <div className="flex flex-col gap-3 pt-2 border-t border-line sm:flex-row sm:items-end sm:justify-between">
                  <ApproveCandidate
                    matchId={matchId}
                    candidateId={row.id}
                    locked={locked}
                    disabled={!approvalsOpen || finished}
                  />
                  <RejectCandidate
                    matchId={matchId}
                    candidateId={row.id}
                    disabled={finished}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
