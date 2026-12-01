import { getTranslations } from 'next-intl/server'
import type { MatchPhase, MatchRosterEntry } from '@/domain/matchView'
import { bagRoleOf } from '@/lib/bag-duty'
import MatchActionForm from './MatchActionForm'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Icon } from '@/components/ui/icons'
import { MemberName } from '@/components/ui/MemberName'
import { Avatar } from '@/components/ui/Avatar'

export default async function RosterList({
  roster, matchId, myEntryId, memberId, asAdmin, phase, takerMemberId, backupMemberId,
}: {
  roster: MatchRosterEntry[]
  matchId: number
  myEntryId: number | null
  memberId: string
  asAdmin: boolean
  phase: MatchPhase
  takerMemberId: string | null
  backupMemberId: string | null
}) {
  const t = await getTranslations('match')
  const editable = phase !== 'locked' && phase !== 'played' && phase !== 'cancelled'
  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-ink flex items-center gap-2">
          <Icon name="users" size={18} className="text-primary" />
          {t('roster')}
        </h2>
        <Badge variant="secondary" size="sm">{roster.length}</Badge>
      </div>

      {roster.length === 0 ? (
        <p className="text-sm text-muted py-4 text-center">{t('rosterEmpty')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {roster.map((entry, index) => {
            const isMe = entry.id === myEntryId
            const role = entry.kind === 'member' ? bagRoleOf(entry.memberId, takerMemberId, backupMemberId) : null
            return (
              <li key={entry.id} className={`py-2.5 flex items-center justify-between gap-3 text-sm ${
                isMe ? 'bg-primary-soft/50 -mx-4 px-4 rounded-[var(--radius-md)] font-medium text-primary' : 'text-ink'
              }`}>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted w-5 text-right font-mono">{index + 1}.</span>
                  <Avatar
                    name={entry.kind === 'guest' ? (entry.guestName ?? '') : (entry.memberNickname?.trim() || entry.memberName || '')}
                    src={entry.kind === 'member' ? entry.memberImage : null}
                    size="sm"
                    aria-hidden="true"
                  />
                  <div>
                    <span className="font-medium">
                      {entry.kind === 'guest' ? <bdi>{entry.guestName}</bdi> : <MemberName name={entry.memberName} nickname={entry.memberNickname} />}
                    </span>
                    {isMe && <Badge variant="primary" size="sm" className="ms-2">{t('you')}</Badge>}
                    {entry.kind === 'guest' && (
                      <span className="ms-2 text-xs text-muted">
                        {entry.hostName
                          ? t.rich('guestOf', { host: entry.hostName, bidi: chunks => <bdi>{chunks}</bdi> })
                          : t('guest')}
                      </span>
                    )}
                    {role && (
                      <span title={t(role === 'taker' ? 'bag.takerIcon' : 'bag.backupIcon')} className="ms-2 inline-flex items-center gap-1 align-middle">
                        <Icon
                          name="backpack"
                          size={16}
                          role="img"
                          aria-label={t(role === 'taker' ? 'bag.takerIcon' : 'bag.backupIcon')}
                          className={role === 'taker' ? 'text-primary' : 'text-muted'}
                        />
                        {role === 'backup' && (
                          <span className="text-xs text-muted">{t('bag.backupIcon')}</span>
                        )}
                      </span>
                    )}
                  </div>
                </div>
                {editable && entry.kind === 'guest' && (asAdmin || entry.hostMemberId === memberId) && (
                  <MatchActionForm intent="removeGuest" matchId={matchId} entryId={entry.id} />
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}
