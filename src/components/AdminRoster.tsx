'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import {
  adminAddEntryAction,
  adminRemoveEntryAction,
  setAttendanceAction,
} from '@/app/actions/admin'
import SubmitButton from './SubmitButton'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Icon } from '@/components/ui/icons'
import { bagRoleOf } from '@/lib/bag-duty'

function ActionError({ code }: { code: string | null }) {
  const t = useTranslations()
  return (
    <div aria-live="polite" className="text-sm font-medium text-danger">
      {code !== null && (t.has('errors.' + code) ? t('errors.' + code) : t('errors.UNKNOWN'))}
    </div>
  )
}

export type RosterRow = {
  entryId: number
  memberId: string | null
  name: string
  hostName: string | null
  kind: 'member' | 'guest'
  attended: boolean | null
}

function AddMemberForm({ matchId, members, locked }: {
  matchId: number
  members: { id: string; name: string }[]
  locked: boolean
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(adminAddEntryAction, null)

  if (members.length === 0) {
    return <p className="text-sm text-muted">{t('admin.match.roster.noAddable')}</p>
  }

  return (
    <form action={formAction} className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 pt-2">
      <input type="hidden" name="matchId" value={matchId} />
      <Field label={t('admin.match.roster.addMember')} className="flex-1">
        <select name="memberId" required defaultValue="" className="h-11 w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus">
          <option value="" disabled>{t('admin.match.roster.choose')}</option>
          {members.map(member => (
            <option key={member.id} value={member.id}><bdi>{member.name}</bdi></option>
          ))}
        </select>
      </Field>
      <Field label={t('admin.match.roster.reason')} className="flex-1">
        <input name="reason" dir="auto" required={locked} className="h-11 w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus" />
      </Field>
      <SubmitButton label={t('admin.match.roster.add')} pendingLabel={t('admin.match.roster.adding')} primary />
      <ActionError code={state?.ok === false ? state.code : null} />
    </form>
  )
}

function RemoveEntry({ matchId, entryId }: { matchId: number; entryId: number }) {
  const t = useTranslations()
  const [state, formAction] = useActionState(adminRemoveEntryAction, null)
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="matchId" value={matchId} />
      <input type="hidden" name="entryId" value={entryId} />
      <input
        name="reason" dir="auto" required placeholder={t('admin.match.roster.reason')}
        className="h-9 rounded-[var(--radius-md)] border border-line bg-surface px-2.5 text-xs text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      />
      <Button type="submit" variant="danger" size="sm">
        {t('admin.match.roster.remove')}
      </Button>
      <ActionError code={state?.ok === false ? state.code : null} />
    </form>
  )
}

function AttendanceToggle({ matchId, entryId, attended, attendanceDisabled }: {
  matchId: number
  entryId: number
  attended: boolean | null
  attendanceDisabled: boolean
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(setAttendanceAction, null)

  if (attendanceDisabled) return null

  return (
    <>
      <form action={formAction} className="flex items-center gap-1.5">
        <input type="hidden" name="matchId" value={matchId} />
        <input type="hidden" name="entryId" value={entryId} />
        <span className="text-xs font-medium text-muted">
          {attended === null
            ? t('admin.match.attendance.unset')
            : attended ? t('admin.match.attendance.present') : t('admin.match.attendance.absent')}
        </span>
        <button
          type="submit" name="attended" value="present" aria-pressed={attended === true}
          className={`h-9 px-3 rounded-[var(--radius-md)] text-xs font-medium transition-colors border ${attended === true
            ? 'border-primary bg-primary text-white shadow-sm'
            : 'border-line bg-surface text-ink hover:bg-surface-muted'}`}
        >
          {t('admin.match.attendance.present')}
        </button>
        <button
          type="submit" name="attended" value="absent" aria-pressed={attended === false}
          className={`h-9 px-3 rounded-[var(--radius-md)] text-xs font-medium transition-colors border ${attended === false
            ? 'border-warning bg-warning text-white shadow-sm'
            : 'border-line bg-surface text-ink hover:bg-surface-muted'}`}
        >
          {t('admin.match.attendance.absent')}
        </button>
      </form>
      <ActionError code={state?.ok === false ? state.code : null} />
    </>
  )
}

export default function AdminRoster({ matchId, rows, members, locked, disabled, attendanceDisabled, takerMemberId, backupMemberId }: {
  matchId: number
  rows: RosterRow[]
  members: { id: string; name: string }[]
  locked: boolean
  disabled: boolean
  attendanceDisabled: boolean
  takerMemberId: string | null
  backupMemberId: string | null
}) {
  const t = useTranslations()

  return (
    <Card variant="default" padding="lg" className="space-y-4">
      <h2 className="text-xl font-semibold text-ink">{t('admin.match.roster.title')}</h2>
      {disabled && (
        <p className="text-sm text-muted">{t('admin.match.roster.finished')}</p>
      )}
      {attendanceDisabled && (
        <p className="text-sm text-muted">{t('admin.match.attendance.disabled')}</p>
      )}

      {rows.length === 0 ? (
        <p className="text-muted">{t('admin.match.roster.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {rows.map(row => {
            const role = row.kind === 'member' ? bagRoleOf(row.memberId, takerMemberId, backupMemberId) : null
            return (
            <li key={row.entryId} className="rounded-[var(--radius-md)] border border-line bg-surface p-4 space-y-3 shadow-subtle">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-ink">
                    <bdi>{row.name}</bdi>
                  </span>
                  {row.kind === 'guest' && (
                    <Badge variant="secondary" size="sm">Guest</Badge>
                  )}
                  {row.kind === 'guest' && row.hostName && (
                    <span className="text-xs text-muted">
                      {t('admin.match.roster.guestOfLabel')} <bdi>{row.hostName}</bdi>
                    </span>
                  )}
                  {role && (
                    <span title={t(role === 'taker' ? 'match.bag.takerIcon' : 'match.bag.backupIcon')} className="inline-flex items-center gap-1 align-middle">
                      <Icon
                        name="backpack"
                        size={16}
                        role="img"
                        aria-label={t(role === 'taker' ? 'match.bag.takerIcon' : 'match.bag.backupIcon')}
                        className={role === 'taker' ? 'text-primary' : 'text-muted'}
                      />
                      {role === 'backup' && (
                        <span className="text-xs text-muted">{t('match.bag.backupIcon')}</span>
                      )}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <AttendanceToggle
                    matchId={matchId}
                    entryId={row.entryId}
                    attended={row.attended}
                    attendanceDisabled={attendanceDisabled}
                  />
                  {!disabled && <RemoveEntry matchId={matchId} entryId={row.entryId} />}
                </div>
              </div>
            </li>
            )
          })}
        </ul>
      )}

      {!disabled && <AddMemberForm matchId={matchId} members={members} locked={locked} />}
    </Card>
  )
}
