import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { expect, it, vi } from 'vitest'

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { useTranslations: () => t }
})
vi.mock('@/app/actions/guestCandidates', () => ({
  approveGuestCandidateAction: vi.fn(),
  rejectGuestCandidateAction: vi.fn(),
}))

import AdminGuestCandidates from '@/components/AdminGuestCandidates'

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

const row = {
  id: 1, guestName: 'Dani', proposerName: 'Ana', proposedAt: 'Fri 09:00',
  status: 'pending' as const, entryStatus: null, decidedAt: null,
}

// The Button class list always contains `disabled:` utilities, so match the real
// attribute React renders on a disabled control instead of the substring.
const disabledButton = /<button[^>]*\sdisabled=""/i

it('disables approval before the guest phase and explains a full roster', async () => {
  const early = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen={false} approvalsOpenAt="Mon 14:00"
      locked={false} spotsLeft={3} finished={false}
    />,
  )
  expect(early).toContain('admin.match.candidates.approvalsOpen')
  expect(early).toMatch(disabledButton)

  const full = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen approvalsOpenAt="Mon 14:00"
      locked={false} spotsLeft={0} finished={false}
    />,
  )
  expect(full).toContain('admin.match.candidates.waitlistHint')
  expect(full).not.toMatch(disabledButton)
})

it('requires a reason after lock', async () => {
  const late = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen approvalsOpenAt="Mon 14:00"
      locked spotsLeft={0} finished={false}
    />,
  )
  expect(late).toContain('admin.match.candidates.reason')
  expect(late).toMatch(/<input(?=[^>]*\sname="reason")[^>]*\srequired=""/i)

  const early = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen approvalsOpenAt="Mon 14:00"
      locked={false} spotsLeft={0} finished={false}
    />,
  )
  expect(early).not.toContain('admin.match.candidates.reason')
  expect(early).not.toMatch(/<input[^>]*name="reason"/i)
})
