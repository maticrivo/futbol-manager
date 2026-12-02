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
  expect(html).toContain('name="attended"')
  expect(html).not.toContain('admin.match.roster.waive')
  expect(html).not.toContain('admin.match.roster.restore')
})

it('hides the attendance toggles and explains why when the match is cancelled', () => {
  const html = renderToStaticMarkup(
    <AdminRoster matchId={1} rows={[row]} members={[]} locked={false} disabled={true}
      attendanceDisabled={true} takerMemberId={null} backupMemberId={null} />,
  )
  expect(html).not.toContain('name="attended"')
  expect(html).toContain('admin.match.attendance.disabled')
})

it('keeps attendance editable after the match is played', () => {
  const html = renderToStaticMarkup(
    <AdminRoster matchId={1} rows={[row]} members={[]} locked={false} disabled={true}
      attendanceDisabled={false} takerMemberId={null} backupMemberId={null} />,
  )
  expect(html).toContain('name="attended"')
  expect(html).not.toContain('admin.match.attendance.disabled')
})
