import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getLocale, getTranslations } from 'next-intl/server'
import ConvertGuestEntriesForm from '@/components/ConvertGuestEntriesForm'
import { getDb } from '@/db'
import { listConvertibleGuestEntries } from '@/domain/billing'
import { listMembers } from '@/domain/members'
import { requireAdmin } from '@/lib/auth'
import { formatMatchDate } from '@/lib/time'
import { Card } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'

export default async function AdminMemberGuestEntriesPage({ params }: {
  params: Promise<{ memberId: string }>
}) {
  await requireAdmin()
  const { memberId: rawMemberId } = await params
  const memberId = rawMemberId.trim()
  if (memberId.length === 0 || memberId.length > 64) notFound()

  const db = getDb()
  const [members, entries, locale, t] = await Promise.all([
    listMembers(db),
    listConvertibleGuestEntries(db, memberId),
    getLocale(),
    getTranslations('admin'),
  ])
  const member = members.find(row => row.id === memberId)
  if (!member) notFound()

  const displayName = member.nickname?.trim() || member.name
  const rows = entries.map(entry => ({
    entryId: entry.entryId,
    guestName: entry.guestName,
    hostName: entry.hostName,
    matchDate: formatMatchDate(entry.kickoffAt, locale),
    hasActivePayment: entry.hasActivePayment,
  }))

  return (
    <div className="space-y-6">
      <Card variant="default" padding="lg" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            {t('members.guestEntries.title')}
          </h1>
          <Button asChild variant="outline" size="sm">
            <Link href="/admin/members">{t('members.guestEntries.back')}</Link>
          </Button>
        </div>
        <p className="text-lg font-semibold text-ink">
          {t('members.guestEntries.forMember', { name: '' })}<bdi>{displayName}</bdi>
        </p>
        <p className="text-sm text-muted">{t('members.guestEntries.hint')}</p>
      </Card>

      <Card variant="default" padding="lg" className="space-y-4">
        {rows.length === 0 ? (
          <p className="text-muted">{t('members.guestEntries.empty')}</p>
        ) : (
          <ConvertGuestEntriesForm memberId={member.id} rows={rows} />
        )}
      </Card>
    </div>
  )
}
