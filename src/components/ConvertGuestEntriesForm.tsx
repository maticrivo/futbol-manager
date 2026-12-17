'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import { convertGuestEntriesAction } from '@/app/actions/admin'
import SubmitButton from './SubmitButton'
import { Badge } from '@/components/ui/Badge'

export type ConvertibleGuestEntryRow = {
  entryId: number
  guestName: string
  hostName: string | null
  matchDate: string
  hasActivePayment: boolean
}

function ActionError({ code }: { code: string | null }) {
  const t = useTranslations()
  return (
    <div aria-live="polite" className="text-sm font-medium text-danger">
      {code !== null && (t.has('errors.' + code) ? t('errors.' + code) : t('errors.UNKNOWN'))}
    </div>
  )
}

export default function ConvertGuestEntriesForm({ memberId, rows }: {
  memberId: string
  rows: ConvertibleGuestEntryRow[]
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(convertGuestEntriesAction, null)

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="memberId" value={memberId} />
      <ul className="space-y-2">
        {rows.map(row => (
          <li key={row.entryId} className="rounded-[var(--radius-md)] border border-line bg-surface p-3">
            <label className="flex flex-wrap items-center justify-between gap-3 cursor-pointer">
              <span className="flex flex-wrap items-center gap-2">
                <input
                  type="checkbox"
                  name="entryId"
                  value={row.entryId}
                  className="size-4 accent-primary"
                />
                <span className="font-medium text-ink"><bdi>{row.guestName}</bdi></span>
                <Badge variant="secondary" size="sm">{t('admin.members.guestEntries.guest')}</Badge>
                {row.hasActivePayment && (
                  <Badge variant="success" size="sm">{t('admin.members.guestEntries.paid')}</Badge>
                )}
              </span>
              <span className="flex flex-wrap items-center gap-3 text-xs text-muted">
                <span>
                  {t('admin.members.guestEntries.host')}: {row.hostName ? <bdi>{row.hostName}</bdi> : '—'}
                </span>
                <span>
                  {t('admin.members.guestEntries.match')}: <bdi>{row.matchDate}</bdi>
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton
          label={t('admin.members.guestEntries.convert')}
          pendingLabel={t('admin.members.guestEntries.converting')}
          primary
        />
        <ActionError code={state?.ok === false ? state.code : null} />
      </div>
    </form>
  )
}
