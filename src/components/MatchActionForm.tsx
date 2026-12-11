'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import {
  claimOfferAction, clearDeclineAction, declineAction, joinQueueAction, leaveQueueAction, removeGuestAction,
  signupAction, withdrawAction,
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

export default function MatchActionForm({ intent, matchId, entryId, candidateId }: FormProps) {
  const t = useTranslations()
  const [state, formAction] = useActionState(actions[intent], null)

  const isPrimary = intent === 'signup' || intent === 'claim'
  // Red when the member gives something up (a spot, a place in line, a guest's spot, a proposal).
  const isDanger = intent === 'decline' || intent === 'withdraw' || intent === 'leave'
    || intent === 'removeGuest' || intent === 'withdrawCandidate'
  // Taking back a "No voy" costs nothing, so it stays quiet.
  const isQuiet = intent === 'undecided'

  if (intent === 'removeGuest') {
    return (
      <form action={formAction}>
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
    <form action={formAction} className="space-y-3">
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
      {intent === 'withdraw' && (
        <Field label={t('match.withdrawReason')}>
          <select
            name="withdrawReason"
            className="w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-ink text-sm focus:outline-none focus:ring-2 focus:ring-focus"
          >
            <option value="">{t('match.withdrawReasonPlaceholder')}</option>
            {withdrawReasons.map(r => (
              <option key={r} value={r}>{t(`match.withdrawReasons.${r}`)}</option>
            ))}
          </select>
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
  )
}
