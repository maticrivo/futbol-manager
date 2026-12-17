'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import { updateDeclineReasonAction, updateWithdrawReasonAction } from '@/app/actions/match'
import { Button } from './ui/Button'
import { Field } from './ui/Field'
import { InlineMessage } from './ui/InlineMessage'

const reasons = ['sick', 'travel', 'injury', 'other'] as const

/**
 * Shows after a withdrawal or a "no" until the member gives a reason or skips.
 * The page renders it from `MatchView.reasonPrompt`, so it survives the revalidation
 * that removes the answer buttons.
 */
export default function ReasonPrompt({ matchId, entryId, mode }: {
  matchId: number
  entryId: number
  mode: 'withdraw' | 'decline'
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(
    mode === 'decline' ? updateDeclineReasonAction : updateWithdrawReasonAction, null,
  )

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="reason-prompt-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-sm space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-xl">
        <h2 id="reason-prompt-title" className="text-lg font-semibold text-ink">{t('match.withdrawReasonTitle')}</h2>
        <form action={formAction} className="space-y-3">
          <input type="hidden" name="matchId" value={matchId} />
          <input type="hidden" name="entryId" value={entryId} />
          <Field label={t('match.withdrawReason')}>
            <select
              name="withdrawReason"
              defaultValue=""
              autoFocus
              className="w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-ink text-sm focus:outline-none focus:ring-2 focus:ring-focus"
            >
              <option value="">{t('match.withdrawReasonPlaceholder')}</option>
              {reasons.map(reason => (
                <option key={reason} value={reason}>{t(`match.withdrawReasons.${reason}`)}</option>
              ))}
            </select>
          </Field>
          {state?.ok === false && (
            <InlineMessage variant="danger" className="text-xs">
              {t.has('errors.' + state.code) ? t('errors.' + state.code) : t('errors.UNKNOWN')}
            </InlineMessage>
          )}
          <div className="flex justify-end gap-2">
            <Button type="submit" name="skip" value="1" variant="ghost" size="sm">
              {t('common.skip')}
            </Button>
            <Button type="submit" variant="primary" size="sm">
              {t('common.save')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
