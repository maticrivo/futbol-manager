# Admin polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the approved admin-page fixes: upcoming matches on the archive, a leaner match page with inline attendance and no member charges, a default field rent with per-month override, and consistent money buttons.

**Architecture:** Mostly server-component data wiring plus small client-component changes. Field rent is a new key in the existing `settings` table; `monthSummary` falls back to it when `expenses` has no row for the month. The match page passes attendance into `AdminRoster` and drops the separate attendance card and charge controls. No schema migration.

**Tech Stack:** Next.js App Router, React 19, strict TypeScript, Drizzle, next-intl, Vitest with `react-dom/static` prerender.

**Spec:** `docs/superpowers/specs/2026-12-02-admin-polish-design.md`

## Global Constraints

- No schema or migration changes.
- New copy in `messages/{he,en,es}.json`; Hebrew is RTL.
- Logical Tailwind utilities only (`ms-`/`me-`/`ps-`/`pe-`); `tests/unit/rtl.test.ts` enforces this.
- Money is integer agorot; parse shekels with the existing `COST_REGEX` and `Math.round(Number(x) * 100)`.
- Domain functions return `Result` via `ok`/`err`; do not throw for expected failures.
- Run `docker compose up -d db` before any test run.
- Verify with `npx tsc --noEmit`, `npm run lint`, `npm test`.

## Review Focus

- **Blank or zero rent:** setting field rent to `0` (or leaving the input blank on a fresh install) must keep the money page and dashboard working, with pot equal to collected money. Pinned in Task 1 and Task 3.
- **Override survives a default change:** a month saved on the money page must keep its value when Settings rent changes later. Pinned in Task 3.
- **Unsaved months follow the default:** a month with no `expenses` row must report the current Settings rent, not zero. Pinned in Task 3.
- **Played match:** after the match is played, neither WhatsApp card renders, while a cancelled match still hides only the roster card. Pinned in Task 6.
- **Guest with mixed payments:** the record-payment form stays hidden while any non-refunded payment exists, and returns only when every payment is refunded. Pinned in Task 7.

---

### Task 1: Field rent in settings domain

**Files:**
- Modify: `src/domain/settings.ts`
- Test: `tests/domain/settings.test.ts`

**Interfaces:**
- Consumes: existing `getSettings` / `updateSettings`.
- Produces: `Settings.fieldRentAgorot: number`; `DEFAULT_SETTINGS.fieldRentAgorot === 0`.

- [ ] **Step 1: Write the failing tests**

In `tests/domain/settings.test.ts`, add `fieldRentAgorot: 0` to the object asserted by `provides default settings for Tuesday Football`, and add:

```ts
it('stores the monthly field rent and rejects negative or fractional values', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member

  expect(await updateSettings(testDb, admin.id, { fieldRentAgorot: 0 })).toMatchObject({ ok: true })
  expect(await updateSettings(testDb, admin.id, { fieldRentAgorot: 25000 })).toMatchObject({ ok: true })
  expect((await getSettings(testDb)).fieldRentAgorot).toBe(25000)

  for (const bad of [-1, 10.5]) {
    expect(await updateSettings(testDb, admin.id, { fieldRentAgorot: bad }))
      .toEqual({ ok: false, code: 'INVALID_SETTING' })
  }
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/settings.test.ts`
Expected: FAIL — default object mismatch / `fieldRentAgorot` not stored.

- [ ] **Step 3: Implement in `src/domain/settings.ts`**

- Add `fieldRentAgorot: number` to `Settings` and `fieldRentAgorot: 0` to `DEFAULT_SETTINGS`.
- Add `'fieldRentAgorot'` to `VALID_SETTING_KEYS`.
- Read it in `getSettings` with `parseNumericSetting(map.get('fieldRentAgorot'), DEFAULT_SETTINGS.fieldRentAgorot)`.
- Validate in `updateSettings`: integer, `>= 0`, `<= 2147483647`, else `err('INVALID_SETTING')`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/settings.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/settings.ts tests/domain/settings.test.ts
git commit -m "feat(settings): add default field rent"
```

---

### Task 2: Settings form, action and copy for field rent

**Files:**
- Modify: `src/app/actions/admin.ts` (`updateSettingsAction`)
- Modify: `src/app/admin/settings/page.tsx`
- Modify: `src/components/SettingsForm.tsx`
- Modify: `messages/en.json`, `messages/he.json`, `messages/es.json`
- Test: `tests/domain/adminActions.test.ts`

**Interfaces:**
- Consumes: `Settings.fieldRentAgorot` from Task 1.
- Produces: form field name `fieldRentShekels`; `SettingsForm` prop `fieldRentShekels: string`.

- [ ] **Step 1: Write the failing test**

In `tests/domain/adminActions.test.ts`, add `data.set('fieldRentShekels', '0')` to the `settingsForm` helper and add:

```ts
it('updateSettingsAction saves the monthly field rent in agorot', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', email: 'boss@example.com', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  expect(await updateSettingsAction(null, settingsForm({ fieldRentShekels: '250' }))).toEqual({ ok: true })
  expect((await getSettings(testDb)).fieldRentAgorot).toBe(25000)

  expect(await updateSettingsAction(null, settingsForm({ fieldRentShekels: 'abc' })))
    .toEqual({ ok: false, code: 'INVALID_SETTING' })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/adminActions.test.ts`
Expected: FAIL — rent stays `0` / malformed value accepted.

- [ ] **Step 3: Implement**

- `updateSettingsAction`: parse `fieldRentShekels` with `stringField(...).trim()` and `COST_REGEX`; on failure return `INVALID_SETTING`; otherwise `patch.fieldRentAgorot = Math.round(Number(value) * 100)`.
- `src/app/admin/settings/page.tsx`: pass `fieldRentShekels={(settings.fieldRentAgorot / 100).toFixed(2)}`.
- `SettingsForm`: add the prop and a required text input named `fieldRentShekels` (`inputMode="decimal"`), placed after `costShekels`.
- Copy in all three locales:
  - `admin.settings.fieldRent`: "Monthly field rent (₪)"
  - `admin.settings.fieldRentHint`: "Default used on the Money page. Any month can override it."

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/domain/adminActions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/admin.ts src/app/admin/settings/page.tsx src/components/SettingsForm.tsx messages tests/domain/adminActions.test.ts
git commit -m "feat(settings): edit monthly field rent"
```

---

### Task 3: Field rent fallback in month summaries

**Files:**
- Modify: `src/domain/billing.ts` (`monthSummary`)
- Test: `tests/domain/billing.test.ts`

**Interfaces:**
- Consumes: `getSettings(tx).fieldRentAgorot`.
- Produces: `monthSummary(...).expenseAgorot` uses the settings rent only when no `expenses` row exists for the month.

- [ ] **Step 1: Write the failing test**

Add `settings` to the `@/db/schema` import in `tests/domain/billing.test.ts` and add:

```ts
it('uses the settings rent for months without an expense and keeps an override', async () => {
  const { adminId } = await setupMember()
  await testDb.insert(settings).values({ key: 'fieldRentAgorot', value: '25000' })

  expect((await monthSummary(testDb, '2027-05')).expenseAgorot).toBe(25000)

  await setMonthlyExpense(testDb, { actorId: adminId, month: '2027-05', fieldCostAgorot: 20000 })
  expect((await monthSummary(testDb, '2027-05')).expenseAgorot).toBe(20000)

  await testDb.update(settings).set({ value: '30000' }).where(eq(settings.key, 'fieldRentAgorot'))
  expect((await monthSummary(testDb, '2027-05')).expenseAgorot).toBe(20000)
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/billing.test.ts`
Expected: FAIL — `expenseAgorot` is `0` for the unsaved month.

- [ ] **Step 3: Implement in `monthSummary`**

Import `getSettings` from `./settings`. Inside the transaction, when no `expenses` row exists, use `(await getSettings(tx)).fieldRentAgorot`; a stored row still wins.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/domain/billing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/billing.ts tests/domain/billing.test.ts
git commit -m "feat(money): default field rent for unsaved months"
```

---

### Task 4: Money page month field and matching button sizes

**Files:**
- Modify: `src/components/MoneySummary.tsx`
- Modify: `src/app/admin/money/page.tsx`
- Modify: `src/components/SubmitButton.tsx`
- Modify: `src/components/BalanceTable.tsx`
- Modify: `messages/en.json`, `messages/he.json`, `messages/es.json`
- Test: `tests/unit/moneySummary.test.tsx`, `tests/unit/submitButton.test.tsx`, `tests/domain/moneyPage.test.tsx`

**Interfaces:**
- Consumes: `MoneySummary` already declares a `month: string` prop.
- Produces: `SubmitButton` prop `size?: 'sm' | 'md'` (default `'md'`).

- [ ] **Step 1: Write the failing tests**

Create `tests/unit/moneySummary.test.tsx`:

```tsx
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import MoneySummary from '@/components/MoneySummary'

vi.mock('@/app/actions/admin', () => ({ setExpenseAction: vi.fn() }))
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))

it('submits the billing month with the rent', () => {
  const html = renderToStaticMarkup(
    <MoneySummary month="2027-03" chargesAgorot={0} memberCollectedAgorot={0} guestCollectedAgorot={0}
      expenseAgorot={25000} differenceAgorot={0} outstandingAgorot={0} locale="en" />,
  )
  expect(html).toContain('name="month"')
  expect(html).toContain('value="2027-03"')
})
```

Create `tests/unit/submitButton.test.tsx`:

```tsx
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import SubmitButton from '@/components/SubmitButton'

it('renders the small size at 36px like Button size="sm"', () => {
  const html = renderToStaticMarkup(
    <form><SubmitButton label="Save" pendingLabel="Saving" size="sm" /></form>,
  )
  expect(html).toContain('h-9')
})
```

In `tests/domain/moneyPage.test.tsx`, replace the `BalanceTable` null mock with a capturing one (declare `let balanceRows: { name: string }[] = []` above it, reset it in `beforeEach`), and add:

```ts
it('shows nicknames in the member balance rows', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await createMember(testDb, { name: 'Ana', nickname: 'Ani' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(balanceRows.map(row => row.name)).toContain('Ani')
  expect(balanceRows.map(row => row.name)).not.toContain('Ana')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/moneySummary.test.tsx tests/unit/submitButton.test.tsx tests/domain/moneyPage.test.tsx`
Expected: FAIL — no `month` input; no `h-9`; balance rows use `Ana`.

- [ ] **Step 3: Implement**

- `MoneySummary`: destructure `month` and render `<input type="hidden" name="month" value={month} />` inside the expense form.
- `src/app/admin/money/page.tsx`: pass `month={month}` to `MoneySummary`.
- `SubmitButton`: add `size?: 'sm' | 'md'` defaulting to `'md'`; `sm` uses `h-9 px-3 text-xs rounded-[var(--radius-sm)]`, `md` keeps the current classes.
- `BalanceTable`: pass `size="sm"` to the "Mark paid" and "Send reminder" `SubmitButton`s. Leave "Record payment" as `Button size="sm"`.
- `src/app/admin/money/page.tsx`: build each balance row's `name` as `member.nickname?.trim() || member.name`.
- Optional copy (all locales): `admin.money.expenseHint` — "Defaults to the field rent in Settings; saving here overrides this month."

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/moneySummary.test.tsx tests/unit/submitButton.test.tsx tests/domain/moneyPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/MoneySummary.tsx src/app/admin/money/page.tsx src/components/SubmitButton.tsx src/components/BalanceTable.tsx messages tests/unit/moneySummary.test.tsx tests/unit/submitButton.test.tsx tests/domain/moneyPage.test.tsx
git commit -m "fix(money): send billing month and align action buttons"
```

---

### Task 5: Upcoming matches above past matches

**Files:**
- Modify: `src/app/admin/matches/page.tsx`
- Modify: `messages/en.json`, `messages/he.json`, `messages/es.json`
- Test: `tests/domain/adminMatchesPage.test.tsx`

**Interfaces:**
- Consumes: `listUpcomingMatches(db, now)` from `src/domain/matches.ts`.
- Produces: none new.

- [ ] **Step 1: Update the failing test**

In `tests/domain/adminMatchesPage.test.tsx`, change the first test so the upcoming match is expected, above the past section:

```ts
expect(html).toContain('matches.upcomingTitle')
expect(html).toContain(`href="/admin/matches/${upcoming.id}"`)
expect(html.indexOf(`href="/admin/matches/${upcoming.id}"`)).toBeLessThan(html.indexOf('matches.title'))
```

Add a test that the upcoming section has its own empty state when only past matches exist, asserting `matches.upcomingEmpty`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/adminMatchesPage.test.tsx`
Expected: FAIL — upcoming match link missing.

- [ ] **Step 3: Implement the page**

Load `listUpcomingMatches(db, now)` in parallel with `listPastMatches`. Render "Upcoming matches" first, then "Past matches", each as a `Card` of the existing rows with its own empty state. Reuse `phaseAt`, `formatMatchHistoryDate`, `admin.dashboard.manageMatch`, and `match.venueTbd`. Add copy in all locales:
- `admin.matches.upcomingTitle`: "Upcoming matches"
- `admin.matches.upcomingEmpty`: "No upcoming matches."

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/domain/adminMatchesPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/matches/page.tsx messages tests/domain/adminMatchesPage.test.tsx
git commit -m "feat(admin): show upcoming matches above the archive"
```

---

### Task 6: Leaner match page — inline attendance, nicknames, no charges, no delete

**Files:**
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `src/components/AdminRoster.tsx`
- Test: `tests/domain/adminMatchPage.test.tsx`, `tests/domain/adminRoster.test.tsx` (new)

**Interfaces:**
- Consumes: `setAttendanceAction`, `roster[].attended`, `roster[].memberNickname`.
- Produces: `RosterRow` gains `attended: boolean | null`, loses `charge`; `AdminRoster` gains `attendanceDisabled: boolean`.

- [ ] **Step 1: Write the failing tests**

In `tests/domain/adminMatchPage.test.tsx`:
- Remove `AttendanceList` and `DeleteMatchForm` from the mocked-component loop.
- Replace the `AdminRoster` mock with a capturing one:

```ts
let rosterProps: Record<string, unknown> | null = null
vi.doMock('@/components/AdminRoster', () => ({
  default: (props: Record<string, unknown>) => { rosterProps = props; return null },
}))
```

- Reset `rosterProps` in `beforeEach`.
- Add:

```ts
it('passes nicknames, attendance and no member charges to the roster', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const ana = (await createMember(testDb, { name: 'Ana', nickname: 'Ani' })).member
  await testDb.insert(entries).values({ matchId: match.id, memberId: ana.id, kind: 'member', status: 'confirmed' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  const rows = rosterProps?.rows as { name: string; attended: boolean | null; charge?: unknown }[]
  expect(rows[0]).toMatchObject({ name: 'Ani', attended: null })
  expect(rows[0]).not.toHaveProperty('charge')
  expect(rosterProps).toMatchObject({ attendanceDisabled: false })
})

it('hides both copy cards once the match is played', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))
  expect(copyProps).toHaveLength(0)
})
```

Create `tests/domain/adminRoster.test.tsx`:

```tsx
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
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/adminMatchPage.test.tsx tests/domain/adminRoster.test.tsx`
Expected: FAIL — roster rows still carry `charge`, no attendance prop, copy still renders for played.

- [ ] **Step 3: Implement**

`src/app/admin/matches/[id]/page.tsx`:
- Drop the `DeleteMatchForm` import and render; keep `CancelMatchForm`.
- Drop the `AttendanceList` import, `attendees` mapping and render.
- Drop the `listMatchCharges` import, the `charges` entry in the `Promise.all`, `chargeByMember`, and `charge` from `rosterRows`.
- Roster display name: `entry.kind === 'guest' ? (entry.guestName ?? '') : (entry.memberNickname?.trim() || entry.memberName || '')`.
- Add `attended: entry.attended` to `rosterRows`.
- Add `attendanceDisabled={current.status === 'cancelled'}` to `AdminRoster`.
- Map `addableMembers` names the same nickname-first way.
- Hide the sign-up card when `current.status === 'played'`; keep the roster card hidden for both `cancelled` and `played`.

`src/components/AdminRoster.tsx`:
- `RosterRow`: remove `charge`, add `attended: boolean | null`.
- Remove `waiveChargeAction` / `restoreChargeAction` imports, `WaiveCharge`, `RestoreCharge` and the charge JSX.
- Import `setAttendanceAction` and add an `AttendanceToggle` subcomponent copied from `AttendanceList` (form posts `matchId`, `entryId`, `attended=present|absent`; two `size`-matching buttons; hides when `attendanceDisabled`).
- Render `AttendanceToggle` in each row, next to the remove control.
- Accept and thread `attendanceDisabled`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/adminMatchPage.test.tsx tests/domain/adminRoster.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add 'src/app/admin/matches/[id]/page.tsx' src/components/AdminRoster.tsx tests/domain/adminMatchPage.test.tsx tests/domain/adminRoster.test.tsx
git commit -m "feat(admin): inline attendance and slimmer match roster"
```

---

### Task 7: Hide guest payment form while a payment is active

**Files:**
- Modify: `src/components/GuestPayments.tsx`
- Test: `tests/domain/guestPayments.test.tsx` (new)

**Interfaces:**
- Consumes: existing `GuestRow.payments[].refunded`.
- Produces: none new.

- [ ] **Step 1: Write the failing test**

```tsx
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import GuestPayments, { type GuestPaymentRow } from '@/components/GuestPayments'

vi.mock('@/app/actions/admin', () => ({
  recordGuestPaymentAction: vi.fn(), refundGuestPaymentAction: vi.fn(),
}))
vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}))

function render(payments: GuestPaymentRow[]) {
  return renderToStaticMarkup(
    <GuestPayments matchId={1} costShekels="35" disabled={false}
      guests={[{ entryId: 1, name: 'Dani', hostName: null, payments }]} />,
  )
}

const active = { id: 1, kind: 'payment' as const, amount: '₪35', note: null, refunded: false }
const refunded = { ...active, refunded: true }

it('shows the record form only when no active payment exists', () => {
  expect(render([])).toContain('admin.match.guests.record')
  expect(render([active])).not.toContain('admin.match.guests.record')
  expect(render([refunded])).toContain('admin.match.guests.record')
  expect(render([active, refunded])).not.toContain('admin.match.guests.record')
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/guestPayments.test.tsx`
Expected: FAIL — the form always renders.

- [ ] **Step 3: Implement in `GuestRow`**

```ts
const hasActivePayment = payments.some(p => p.kind === 'payment' && !p.refunded)
```

Render `RecordPayment` only when `!disabled && !hasActivePayment`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/domain/guestPayments.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/GuestPayments.tsx tests/domain/guestPayments.test.tsx
git commit -m "feat(admin): hide guest payment form once paid"
```

---

### Task 8: Full verification

- [ ] **Step 1: Run the type checker**

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 2: Run the linter**

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 3: Run the full test suite**

Run: `npm test`
Expected: all suites pass.

- [ ] **Step 4: Commit any fixes**

```bash
git add -A
git commit -m "test: fix regressions from admin polish"
```

Only commit if steps 1–3 required changes; otherwise leave the tree clean.
