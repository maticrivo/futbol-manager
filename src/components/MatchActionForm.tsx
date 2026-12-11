'use client'

import { useActionState, useState, useEffect } from 'react'
import { useTranslations } from 'next-intl'
import {
  claimOfferAction, clearDeclineAction, declineAction, joinQueueAction, leaveQueueAction, removeGuestAction,
  signupAction, updateDeclineReasonAction, updateWithdrawReasonAction, withdrawAction,
} from '@/app/actions/match'
import { proposeGuestCandidateAction, withdrawGuestCandidateAction } from '@/app/actions/guestCandidates'
import { Button } from './ui/Button'
import { Field } from './ui/Field'
import { InlineMessage } from './ui/InlineMessage'

const actions = {
  signup: signupAction,
  withdraw: withdrawAction,
  decline: declineAction,
  undecided: clearDeclineAction,
  join: joinQueueAction,
  leave: leaveQueueAction,
  claim: claimOfferAction,
  removeGuest: removeGuestAction,
  proposeCandidate: proposeGuestCandidateAction,
  withdrawCandidate: withdrawGuestCandidateAction,
}

const updateReasonActions = {
  withdraw: updateWithdrawReasonAction,
  decline: updateDeclineReasonAction,
}

const labels = {
  signup: 'match.signup',
  withdraw: 'match.withdraw',
  decline: 'match.decline',
  undecided: 'match.notSure',
  join: 'queue.join',
  leave: 'queue.leave',
  claim: 'queue.claim',
  removeGuest: 'match.removeGuest',
  proposeCandidate: 'match.candidates.propose',
  withdrawCandidate: 'match.candidates.withdraw',
} as const

const withdrawReasons = ['sick', 'travel', 'injury', 'other'] as const

type FormProps = { matchId: number; candidateId?: number } & (
  | { intent: 'withdraw' | 'claim' | 'removeGuest'; entryId: number; candidateId?: never }
  | { intent: 'withdrawCandidate'; candidateId: number; entryId?: never }
  | {
    intent: 'signup' | 'join' | 'leave' | 'decline' | 'undecided' | 'proposeCandidate'
    entryId?: never
    candidateId?: never
  }
)

function ActionError({ code }: { code: string | null }) {
  const t = useTranslations()
  if (code === null) return null
  return (
    <InlineMessage variant="danger" className="mt-2 text-xs">
      {t.has('errors.' + code) ? t('errors.' + code) : t('errors.UNKNOWN')}
    </InlineMessage>
  )
}

function ReasonDialog({
  isOpen,
  onClose,
  onConfirm,
  title,
  placeholder,
  submitLabel,
}: {
  isOpen: boolean
  onClose: () => void
  onConfirm: (reason: string) => void
  title: string
  placeholder: string
  submitLabel: string
}) {
  const t = useTranslations()

  return (
    <dialog
      open={isOpen}
      onClose={onClose}
      className="fixed inset-0 z-50 m-auto max-w-sm rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-xl"
      style={{ backdropFilter: 'blur(2px)', background: 'rgba(0,0,0,0.3)' }}
    >
      <form method="dialog" onSubmit={e => { e.preventDefault(); const form = e.currentTarget as HTMLFormElement; const sel = form.elements.namedItem('withdrawReason') as HTMLSelectElement; onConfirm(sel?.value || ''); }}>
        <h3 className="text-lg font-semibold text-ink mb-4">{title}</h3>
        <Field label={t('match.withdrawReason')}>
          <select
            name="withdrawReason"
            className="w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-ink text-sm focus:outline-none focus:ring-2 focus:ring-focus"
            defaultValue=""
          >
            <option value="">{placeholder}</option>
            {withdrawReasons.map(r => (
              <option key={r} value={r}>{t(`match.withdrawReasons.${r}`)}</option>
            ))}
          </select>
        </Field>
        <div className="flex justify-end gap-2 mt-4">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('common.skip')}
          </Button>
          <Button type="submit" variant="danger" size="sm">
            {submitLabel}
          </Button>
        </div>
      </form>
      <form method="dialog" style={{ position: 'absolute', inset: 0 }} onSubmit={onClose} />
    </dialog>
  )
}

export default function MatchActionForm({ intent, matchId, entryId, candidateId }: FormProps) {
  const t = useTranslations()
  const [state, formAction] = useActionState(actions[intent], null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [reasonState, setReasonState] = useState<{ ok: boolean; code?: string } | null>(null)

  const isPrimary = intent === 'signup' || intent === 'claim'
  const isDanger = intent === 'decline' || intent === 'withdraw' || intent === 'leave'
    || intent === 'removeGuest' || intent === 'withdrawCandidate'
  const isQuiet = intent === 'undecided'

  const needsReason = intent === 'withdraw' || intent === 'decline'

  // Open dialog after successful withdrawal/decline
  useEffect(() => {
    if (state?.ok && needsReason && !dialogOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDialogOpen(true)
    }
  }, [state, needsReason, dialogOpen])

  const handleCloseDialog = () => {
    setDialogOpen(false)
    setReasonState(null)
  }

  const handleConfirm = async (reason: string) => {
    const updateAction = updateReasonActions[intent as 'withdraw' | 'decline']
    if (!updateAction) return

    const formData = new FormData()
    formData.append('matchId', String(matchId))
    if (entryId) formData.append('entryId', String(entryId))
    formData.append('withdrawReason', reason)

    const result = await updateAction(null, formData)
    setReasonState(result)
    if (result.ok) {
      setDialogOpen(false)
    }
  }

  if (intent === 'removeGuest') {
    return (
      <form action={formAction} data-intent={intent} data-match-id={matchId}>
        <input type="hidden" name="matchId" value={matchId} />
        {entryId !== undefined && <input type="hidden" name="entryId" value={entryId} />}
        <Button type="submit" variant="dangerGhost" size="sm">
          {t(labels[intent])}
        </Button>
        <ActionError code={state?.ok === false ? state.code : null} />
      </form>
    )
  }

  return (
    <>
      <form
        action={formAction}
        className="space-y-3"
        data-intent={intent}
        data-match-id={matchId}
        data-entry-id={entryId ?? ''}
      >
        <input type="hidden" name="matchId" value={matchId} />
        {entryId !== undefined && <input type="hidden" name="entryId" value={entryId} />}
        {candidateId !== undefined && <input type="hidden" name="candidateId" value={candidateId} />}
        {intent === 'proposeCandidate' && (
          <Field label={t('match.candidates.name')}>
            <input
              name="guestName"
              dir="auto"
              required
              maxLength={120}
              className="w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-ink text-sm focus:outline-none focus:ring-2 focus:ring-focus"
              placeholder={t('match.candidates.namePlaceholder')}
            />
          </Field>
        )}
        <Button
          type="submit"
          variant={isDanger ? 'dangerOutline' : isQuiet ? 'ghost' : isPrimary ? 'primary' : 'secondary'}
          size="md"
          className="w-full sm:w-auto"
        >
          {t(labels[intent])}
        </Button>
        <ActionError code={state?.ok === false ? state.code : null} />
      </form>
      {needsReason && (
        <ReasonDialog
          isOpen={dialogOpen}
          onClose={handleCloseDialog}
          onConfirm={handleConfirm}
          title={t(labels[intent])}
          placeholder={t('match.withdrawReasonPlaceholder')}
          submitLabel={t(labels[intent])}
        />
      )}
      {reasonState?.ok === false && (
        <InlineMessage variant="danger" className="mt-2 text-xs">
          {t.has('errors.' + reasonState.code) ? t('errors.' + reasonState.code!) : t('errors.UNKNOWN')}
        </InlineMessage>
      )}
    </>
  )
}