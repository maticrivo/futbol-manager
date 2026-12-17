'use client'

import { useActionState, useState } from 'react'
import { useTranslations } from 'next-intl'
import { setMemberRoleAction, setMemberStatusAction } from '@/app/actions/admin'
import { Button } from './ui/Button'
import { Field } from './ui/Field'
import SubmitButton from './SubmitButton'

function ActionError({ code }: { code: string | null }) {
  const t = useTranslations()
  return (
    <div aria-live="polite" className="text-sm text-danger mt-1">
      {code !== null && (t.has('errors.' + code) ? t('errors.' + code) : t('errors.UNKNOWN'))}
    </div>
  )
}

export default function MemberActions({
  memberId,
  isSelf,
  status,
  role,
  isSuperuser,
}: {
  memberId: string
  isSelf: boolean
  status: 'active' | 'disabled' | 'pending'
  role: 'member' | 'admin'
  isSuperuser: boolean
}) {
  const t = useTranslations()
  const [statusState, statusAction] = useActionState(setMemberStatusAction, null)
  const [roleState, roleAction] = useActionState(setMemberRoleAction, null)
  const [disabling, setDisabling] = useState(false)

  const canDisable = !(isSelf && status === 'active')
  const disableTrigger = (
    <button
      type="button"
      onClick={() => setDisabling(true)}
      className="cursor-pointer border font-medium hover:bg-current/5 px-4 py-2 rounded-md"
    >
      {t('admin.members.disable')}
    </button>
  )

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {status === 'pending' && (
          <>
            <form action={statusAction}>
              <input type="hidden" name="memberId" value={memberId} />
              <input type="hidden" name="status" value="active" />
              <SubmitButton
                label={t('admin.members.approve')}
                pendingLabel={t('admin.members.working')}
                primary
              />
            </form>
            {disableTrigger}
          </>
        )}
        {status === 'active' && (
          canDisable ? disableTrigger : (
            <span className="text-sm text-muted">{t('admin.members.selfNote')}</span>
          )
        )}
        {status === 'disabled' && (
          <form action={statusAction}>
            <input type="hidden" name="memberId" value={memberId} />
            <input type="hidden" name="status" value="active" />
            <SubmitButton
              label={t('admin.members.enable')}
              pendingLabel={t('admin.members.working')}
            />
          </form>
        )}
      </div>
      {!disabling && <ActionError code={statusState?.ok === false ? statusState.code : null} />}
      {disabling && (status === 'active' || status === 'pending') && (
        <div role="dialog" aria-modal="true" aria-labelledby={`disable-reason-title-${memberId}`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm space-y-4 rounded-[var(--radius-lg)] border border-line bg-surface p-6 shadow-xl">
            <h2 id={`disable-reason-title-${memberId}`} className="text-lg font-semibold text-ink">{t('admin.members.disableReasonTitle')}</h2>
            <form action={statusAction} className="space-y-3">
              <input type="hidden" name="memberId" value={memberId} />
              <input type="hidden" name="status" value="disabled" />
              <Field label={t('admin.members.disableReasonLabel')}>
                <textarea
                  name="reason"
                  rows={3}
                  maxLength={255}
                  autoFocus
                  dir="auto"
                  placeholder={t('admin.members.disableReasonPlaceholder')}
                  className="w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                />
              </Field>
              <ActionError code={statusState?.ok === false ? statusState.code : null} />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDisabling(false)}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" variant="danger" size="sm">
                  {t('admin.members.disable')}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {role === 'admin' ? (
          isSuperuser ? (
            <span className="text-sm text-muted">{t('admin.members.superuserNote')}</span>
          ) : isSelf ? (
            <span className="text-sm text-muted">{t('admin.members.selfRoleNote')}</span>
          ) : (
            <form action={roleAction}>
              <input type="hidden" name="memberId" value={memberId} />
              <input type="hidden" name="role" value="member" />
              <SubmitButton
                label={t('admin.members.removeAdmin')}
                pendingLabel={t('admin.members.working')}
              />
            </form>
          )
        ) : status === 'active' ? (
          <form action={roleAction}>
            <input type="hidden" name="memberId" value={memberId} />
            <input type="hidden" name="role" value="admin" />
            <SubmitButton
              label={t('admin.members.makeAdmin')}
              pendingLabel={t('admin.members.working')}
            />
          </form>
        ) : null}
      </div>
      <ActionError code={roleState?.ok === false ? roleState.code : null} />
    </div>
  )
}
