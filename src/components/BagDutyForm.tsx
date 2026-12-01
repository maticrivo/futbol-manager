'use client'

import { useActionState } from 'react'
import { useTranslations } from 'next-intl'
import { drawBagDutyAction, recordBagDutyAction } from '@/app/actions/admin'
import type { BagPerson } from '@/domain/matchView'
import type { TakerOption } from '@/lib/bag-duty'
import SubmitButton from './SubmitButton'
import { Card } from '@/components/ui/Card'
import { Field } from '@/components/ui/Field'
import { InlineMessage } from '@/components/ui/InlineMessage'
import { MemberName } from '@/components/ui/MemberName'

const SELECT_CLASS = 'h-11 w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus'

function PersonLine({ label, person, muted = false }: { label: string; person: BagPerson; muted?: boolean }) {
  return (
    <p className={`text-sm ${muted ? 'text-muted' : 'text-ink'}`}>
      {label}{' '}
      <MemberName name={person.name} nickname={person.nickname} />
    </p>
  )
}

export default function BagDutyForm({ matchId, assigned, backup, actual, members, disabled, canDraw, drawAt, holder }: {
  matchId: number
  assigned: BagPerson | null
  backup: BagPerson | null
  actual: BagPerson | null
  members: TakerOption[]
  disabled: boolean
  canDraw: boolean
  drawAt: string
  holder: BagPerson | null
}) {
  const t = useTranslations()
  const [state, formAction] = useActionState(recordBagDutyAction, null)
  const [drawState, drawFormAction] = useActionState(drawBagDutyAction, null)

  return (
    <Card variant="default" padding="lg" className="space-y-4">
      <h2 className="text-xl font-semibold text-ink">{t('admin.match.bag.title')}</h2>

      {holder && (
        <p className="text-sm text-ink">
          {t('admin.match.bag.holder')}{' '}
          <MemberName name={holder.name} nickname={holder.nickname} />
        </p>
      )}

      <div className="space-y-1">
        {assigned ? (
          <>
            <PersonLine label={t('admin.match.bag.assigned', { name: '' }).trim()} person={assigned} />
            {backup && <PersonLine label={t('admin.match.bag.backup', { name: '' }).trim()} person={backup} muted />}
          </>
        ) : (
          <p className="text-sm text-muted">{t('admin.match.bag.noDraw')}</p>
        )}
      </div>

      {actual && (
        <p className="text-sm text-ink">
          {t('admin.match.bag.recordedLabel')}{' '}
          <MemberName name={actual.name} nickname={actual.nickname} />
        </p>
      )}

      <p className="text-sm text-muted">{t('admin.match.bag.scheduled', { time: drawAt })}</p>

      {canDraw && (
        <div className="space-y-2">
          <form action={drawFormAction}>
            <input type="hidden" name="matchId" value={matchId} />
            <SubmitButton label={t('admin.match.bag.drawNow')} pendingLabel={t('admin.match.bag.drawing')} primary />
          </form>
          {drawState?.ok === false && (
            <div aria-live="polite">
              <InlineMessage variant="danger">
                {t.has('errors.' + drawState.code) ? t('errors.' + drawState.code) : t('errors.UNKNOWN')}
              </InlineMessage>
            </div>
          )}
        </div>
      )}

      {disabled ? (
        <p className="text-sm text-muted">{t('admin.match.bag.waiting')}</p>
      ) : (
        <form action={formAction} className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
          <input type="hidden" name="matchId" value={matchId} />
          <Field label={t('admin.match.bag.actual')} className="flex-1">
            <select
              key={actual?.memberId ?? ''}
              name="memberId"
              defaultValue={actual?.memberId ?? ''}
              className={SELECT_CLASS}
            >
              <option value="">{t('admin.match.bag.none')}</option>
              {members.map(member => (
                <option key={member.id} value={member.id}>
                  {member.offRoster
                    ? <><bdi>{member.name}</bdi> ({t('admin.match.bag.offRoster')})</>
                    : <bdi>{member.name}</bdi>}
                </option>
              ))}
            </select>
          </Field>
          <SubmitButton label={t('admin.match.bag.save')} pendingLabel={t('admin.match.bag.saving')} primary />
        </form>
      )}

      {state?.ok === true && (
        <div aria-live="polite">
          <InlineMessage variant="success">{t('admin.match.bag.saved')}</InlineMessage>
        </div>
      )}

      {state?.ok === false && (
        <div aria-live="polite">
          <InlineMessage variant="danger">
            {t.has('errors.' + state.code) ? t('errors.' + state.code) : t('errors.UNKNOWN')}
          </InlineMessage>
        </div>
      )}
    </Card>
  )
}
