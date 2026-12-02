import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import AdminRoster from '@/components/AdminRoster'

vi.mock('@/app/actions/admin', () => ({
  adminAddEntryAction: vi.fn(), adminRemoveEntryAction: vi.fn(),
  restoreChargeAction: vi.fn(), waiveChargeAction: vi.fn(),
  setAttendanceAction: vi.fn(),
}))
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))

const row = {
  entryId: 1, memberId: 'm1', name: 'Ani', hostName: null, kind: 'member' as const, attended: null,
}

it('renders show/no-show in the roster row and no charge controls', () => {
  const html = renderToStaticMarkup(
    <AdminRoster matchId={1} rows={[row]} members={[]} locked={false} disabled={false}
      attendanceDisabled={false} takerMemberId={null} backupMemberId={null} />,
  )
  expect(html).toContain('admin.match.attendance.present')
  expect(html).toContain('admin.match.attendance.absent')
  expect(html).not.toContain('admin.match.roster.waive')
  expect(html).not.toContain('admin.match.roster.restore')
})
