'use client'

import { useActionState, useState } from 'react'
import { useTranslations } from 'next-intl'
import {
  recordPaymentAction, restoreChargeAction, sendReminderAction, waiveChargeAction,
} from '@/app/actions/admin'
import PaymentForm from './PaymentForm'
import SubmitButton from './SubmitButton'
import { Card } from './ui/Card'
import { Button } from './ui/Button'
import { Badge } from './ui/Badge'

export type BalanceCharge = {
  id: number
  matchId: number
  amountLabel: string
  matchLabel: string
  status: 'charged' | 'waived'
}

export type BalanceRow = {
  id: string
  name: string
  balanceAgorot: number
  balanceLabel: string
  credit: boolean
  charges: BalanceCharge[]
}

function ActionError({ code }: { code: string | null }) {
  const t = useTranslations()
  if (code === null) return null
  return (
    <div aria-live="polite" className="text-sm text-danger mt-1">
      {t.has('errors.' + code) ? t('errors.' + code) : t('errors.UNKNOWN')}
    </div>
  )
}

function ChargeRow({ charge }: { charge: BalanceCharge }) {
  const t = useTranslations()
  const [waiveState, waiveAction] = useActionState(waiveChargeAction, null)
  const [restoreState, restoreAction] = useActionState(restoreChargeAction, null)
  const waived = charge.status === 'waived'

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-line bg-surface-muted p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ink"><bdi>{charge.matchLabel}</bdi></span>
        <span className="font-semibold text-ink"><bdi>{charge.amountLabel}</bdi></span>
        {waived && <Badge variant="secondary" size="sm">{t('admin.match.roster.waived')}</Badge>}
      </div>
      {waived ? (
        <form action={restoreAction} className="flex items-center gap-2">
          <input type="hidden" name="matchId" value={charge.matchId} />
          <input type="hidden" name="chargeId" value={charge.id} />
          <Button type="submit" variant="outline" size="sm">
            {t('admin.match.roster.restore')}
          </Button>
          <ActionError code={restoreState?.ok === false ? restoreState.code : null} />
        </form>
      ) : (
        <form action={waiveAction} className="flex items-center gap-2">
          <input type="hidden" name="matchId" value={charge.matchId} />
          <input type="hidden" name="chargeId" value={charge.id} />
          <input
            name="reason" dir="auto" required aria-label={t('admin.match.roster.reason')}
            placeholder={t('admin.match.roster.reason')}
            className="h-9 w-32 rounded-[var(--radius-md)] border border-line bg-surface px-2.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          />
          <Button type="submit" variant="outline" size="sm">
            {t('admin.match.roster.waive')}
          </Button>
          <ActionError code={waiveState?.ok === false ? waiveState.code : null} />
        </form>
      )}
    </li>
  )
}

function MemberCard({ row }: { row: BalanceRow }) {
  const t = useTranslations()
  const [markState, markAction] = useActionState(recordPaymentAction, null)
  const [reminderState, reminderAction] = useActionState(sendReminderAction, null)
  const [showPayment, setShowPayment] = useState(false)
  const owes = row.balanceAgorot > 0

  return (
    <Card variant="default" padding="md" className="space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <span className="font-semibold text-lg text-ink"><bdi>{row.name}</bdi></span>
        </div>
        <div>
          {row.credit ? (
            <Badge variant="success" size="md">
              Credit: <bdi>{row.balanceLabel}</bdi>
            </Badge>
          ) : owes ? (
            <Badge variant="danger" size="md">
              Owes: <bdi>{row.balanceLabel}</bdi>
            </Badge>
          ) : (
            <Badge variant="secondary" size="md">
              Settled
            </Badge>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-line">
        {owes && (
          <form action={markAction}>
            <input type="hidden" name="memberId" value={row.id} />
            <input type="hidden" name="amountShekels" value={(row.balanceAgorot / 100).toFixed(2)} />
            <input type="hidden" name="method" value="paybox" />
            <SubmitButton label={t('admin.money.markPaid')} pendingLabel={t('admin.money.working')} size="sm" />
          </form>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowPayment(!showPayment)}
        >
          {showPayment ? t('admin.money.close') : t('admin.money.submit')}
        </Button>
        {owes && (
          <form action={reminderAction}>
            <input type="hidden" name="memberId" value={row.id} />
            <SubmitButton label={t('admin.money.sendReminder')} pendingLabel={t('admin.money.sending')} size="sm" />
          </form>
        )}
      </div>

      {row.charges.length > 0 && (
        <details className="pt-2 border-t border-line">
          <summary className="cursor-pointer text-sm font-medium text-ink">
            {t('admin.money.charges')} ({row.charges.length})
          </summary>
          <ul className="mt-2 space-y-2">
            {row.charges.map(charge => <ChargeRow key={charge.id} charge={charge} />)}
          </ul>
        </details>
      )}

      {showPayment && (
        <div className="pt-3 border-t border-line bg-surface-muted p-3 rounded-[var(--radius-md)]">
          <PaymentForm memberId={row.id} />
        </div>
      )}

      <ActionError code={markState?.ok === false ? markState.code : null} />
      <ActionError code={reminderState?.ok === false ? reminderState.code : null} />
      {reminderState?.ok === true && (
        <div aria-live="polite" className="text-sm text-primary">
          {t('admin.money.reminderSent')}
        </div>
      )}
    </Card>
  )
}

export default function BalanceTable({ rows }: { rows: BalanceRow[] }) {
  const t = useTranslations()
  if (rows.length === 0) {
    return <p className="text-muted">{t('admin.money.empty')}</p>
  }
  return (
    <section className="space-y-3">
      {rows.map(row => <MemberCard key={row.id} row={row} />)}
    </section>
  )
}
