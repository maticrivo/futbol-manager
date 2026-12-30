'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import { recordGuestPaymentAction } from '@/app/actions/admin'
import SubmitButton from './SubmitButton'

export default function GuestMarkPaidForm({ matchId, entryId, costShekels }: {
  matchId: number
  entryId: number
  costShekels: string
}) {
  const t = useTranslations('guests')
  const rootT = useTranslations()
  const [state, formAction] = useActionState(recordGuestPaymentAction, null)

  return (
    <form action={formAction}>
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="entryId" value={entryId} />
      <input type="hidden" name="amountShekels" value={costShekels} />
      <SubmitButton label={t('markPaid')} pendingLabel={t('markingPaid')} size="sm" />
      {state?.ok === false && (
        <div aria-live="polite" className="text-xs text-danger mt-1">
          {rootT.has('errors.' + state.code) ? rootT('errors.' + state.code) : rootT('errors.UNKNOWN')}
        </div>
      )}
    </form>
  )
}
