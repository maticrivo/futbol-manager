import { getLocale, getTranslations } from 'next-intl/server'
import type { MatchView } from '@/domain/matchView'
import { formatMatchDate } from '@/lib/time'
import MatchActionForm from './MatchActionForm'
import { Card } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Icon } from '@/components/ui/icons'
import { InlineMessage } from '@/components/ui/InlineMessage'
import { MemberName } from '@/components/ui/MemberName'

type Offer = NonNullable<MatchView['myOffer']>

function OfferBody({ offer, matchId, locale, t, extra }: {
  offer: Offer
  matchId: number
  locale: string
  t: Awaited<ReturnType<typeof getTranslations<'queue'>>>
  extra: 'decline' | 'remove'
}) {
  const expiration = offer.offerExpiresAt
  return (
    <div className="space-y-3 mt-1">
      {expiration && (
        <p className="text-xs">
          {t.rich('expires', {
            expiration: formatMatchDate(expiration, locale),
            bidi: chunks => <bdi><time dateTime={expiration.toISOString()}>{chunks}</time></bdi>,
          })}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <MatchActionForm key={offer.id} intent="claim" matchId={matchId} entryId={offer.id} />
        {extra === 'decline'
          ? <MatchActionForm key="offer-decline" intent="decline" matchId={matchId} />
          : <MatchActionForm key={`remove-${offer.id}`} intent="removeGuest" matchId={matchId} entryId={offer.id} />}
      </div>
    </div>
  )
}

export default async function QueuePanel({
  match, phase, spotsLeft, queue, queuePosition, myEntry, myQueueEntry, myOffer, guestOffers, memberId, asAdmin,
}: Pick<
  MatchView,
  'match' | 'phase' | 'spotsLeft' | 'queue' | 'queuePosition' | 'myEntry' | 'myQueueEntry' | 'myOffer' | 'guestOffers'
> & { memberId: string; asAdmin: boolean }) {
  const [locale, t, tm] = await Promise.all([
    getLocale(), getTranslations('queue'), getTranslations('match'),
  ])
  const queueOpen = phase === 'open' || phase === 'guest'
  const editable = queueOpen
  const canJoin = queueOpen && spotsLeft === 0 && !myEntry && !myOffer && !myQueueEntry
  const canLeave = queueOpen && myQueueEntry !== null

  if (!queueOpen && queue.length === 0 && !myOffer && guestOffers.length === 0 && queuePosition === null) {
    return null
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-ink flex items-center gap-2">
          <Icon name="clock" size={18} className="text-warning" />
          {t('title')}
        </h2>
        {queuePosition !== null && (
          <Badge variant="warning" size="sm">
            {t('position', { position: queuePosition })}
          </Badge>
        )}
      </div>

      {myOffer && queueOpen && (
        <InlineMessage variant="warning" title={t('offered')} icon={<Icon name="alert-triangle" size={18} />}>
          <OfferBody offer={myOffer} matchId={match.id} locale={locale} t={t} extra="decline" />
        </InlineMessage>
      )}

      {queueOpen && guestOffers.map(offer => (
        <InlineMessage
          key={offer.id}
          variant="warning"
          title={t('guestOffered', { name: offer.guestName ?? '' })}
          icon={<Icon name="alert-triangle" size={18} />}
        >
          <OfferBody offer={offer} matchId={match.id} locale={locale} t={t} extra="remove" />
        </InlineMessage>
      ))}

      {queue.length === 0 ? (
        <p className="text-sm text-muted py-2">{t('empty')}</p>
      ) : (
        <ol className="space-y-2">
          {queue.map((entry, index) => (
            <li key={entry.id} className="flex items-center justify-between gap-2 text-sm py-1.5 px-3 bg-surface-muted rounded-[var(--radius-sm)]">
              <span className="flex flex-wrap items-center gap-2 font-medium text-ink">
                <span className="text-xs text-muted font-mono">{index + 1}.</span>
                {entry.kind === 'guest' ? (
                  <>
                    <bdi>{entry.guestName}</bdi>
                    {entry.hostName && (
                      <span className="text-xs font-normal text-muted">
                        {tm.rich('guestOf', { host: entry.hostName, bidi: chunks => <bdi>{chunks}</bdi> })}
                      </span>
                    )}
                  </>
                ) : (
                  <MemberName name={entry.memberName} nickname={entry.memberNickname} />
                )}
              </span>
              {editable && entry.kind === 'guest' && (asAdmin || entry.hostMemberId === memberId) && (
                <MatchActionForm intent="removeGuest" matchId={match.id} entryId={entry.id} />
              )}
            </li>
          ))}
        </ol>
      )}

      <div className="pt-2 flex flex-wrap gap-2">
        {canJoin && <MatchActionForm key="join" intent="join" matchId={match.id} />}
        {canLeave && <MatchActionForm key="leave" intent="leave" matchId={match.id} />}
      </div>
    </Card>
  )
}
