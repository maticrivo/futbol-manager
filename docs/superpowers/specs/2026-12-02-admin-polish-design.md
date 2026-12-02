# Admin polish — upcoming matches, roster, field rent — design

2026-12-02

## Intent

A round of admin-UI fixes after using the pages in practice. Nothing about
the weekly cycle changes; the pages should show the right things and stop
showing the wrong ones.

- `/admin/matches` lists only past matches, so the admin has to go through
  the dashboard to reach an upcoming one.
- The match page carries a delete button (cancel is the supported action),
  a separate attendance card that duplicates the roster, member charges
  that belong to the money page, and WhatsApp copy that is pointless after
  the match is played.
- The money page's field-rent form cannot be saved at all.
- The three money-page actions render at two different sizes.

## Goals

- Upcoming matches appear above past matches on `/admin/matches`.
- The match page has no delete button; cancel remains.
- Show/no-show lives in each roster row; attendance, roster and copy use
  nicknames consistently.
- Member charges are not shown or editable on the match page.
- The guest "record payment" form disappears once a payment exists, and
  returns if that payment is refunded.
- Sign-up and roster WhatsApp copy is hidden once the match is played.
- Field rent has a default in Settings and a per-month override on Money.
- The three money-page buttons are the same size.

## Non-goals

- No change to charge, payment, refund or cancel domain logic.
- No removal of the delete-match domain function or server action (unused
  from the UI, but still covered by tests).
- No "reset to default" control on Money; saving a fresh value is the
  override, and months never saved simply follow Settings.
- No new schema or migration.

## Approaches

1. **Field rent: global setting only** — one value for every month. Simple,
   but loses the ability to record a month where rent differed.
2. **Field rent: per month only** — fix the existing form. Cheapest, but the
   admin still has to type rent every month.
3. **Field rent: default in Settings + per-month override on Money** —
   chosen. Settings holds the recurring rent; a month with no saved expense
   uses it, and saving on Money writes that month's value.
4. **Attendance: keep the separate card** — rejected; it repeats the roster
   and the partner wants show/no-show where the names are.
5. **Attendance: inline in the roster row** — chosen; one list to scan after
   a match.

## Design

### Matches archive (`/admin/matches`)

- Load `listUpcomingMatches(db, now)` alongside the existing past list.
- Two sections in order: "Upcoming matches" then "Past matches". Each is a
  `Card` of the existing row layout (date, venue, phase badge, manage
  button), with its own empty state.
- New copy: `admin.matches.upcomingTitle`, `admin.matches.upcomingEmpty`.
  Keep `admin.matches.title` ("Past matches") and `empty`.

### Match page (`/admin/matches/[id]`)

- Remove the `DeleteMatchForm` import and render. `CancelMatchForm` stays.
- Roster rows carry `attended` (already loaded via `getMatchView`).
  `AdminRoster` renders present/absent toggles per row using
  `setAttendanceAction`, exactly like the current `AttendanceList`.
  Attendance stays editable after the match is played; it is disabled only
  when the match is cancelled — separate `attendanceDisabled` prop from the
  roster-editing `disabled` prop.
- Delete the separate `AttendanceList` render and the `attendees` mapping;
  keep the component file if unused.
- Display names use `memberNickname?.trim() || memberName || ''` in roster
  rows, attendance and the add-member select (guest rows keep guest name).
- Remove member charges from the page: drop the `listMatchCharges` call,
  `chargeByMember`, the amount/waived badge and the waive/restore controls
  from `AdminRoster`. Charge actions and domain stay for the money page.
- Hide the WhatsApp cards when the match is played: sign-up copy hidden for
  `played`; roster copy stays hidden for `cancelled` and is now also hidden
  for `played`.
- Guest payments: in `GuestRow`, show `RecordPayment` only when the guest
  has no active payment (`kind === 'payment' && !refunded`). A refunded
  payment makes the form reappear.

### Settings — field rent

- Add `fieldRentAgorot: number` to `Settings` and `DEFAULT_SETTINGS`
  (default `0`; rent is not known until an admin sets it).
- Add `fieldRentAgorot` to `VALID_SETTING_KEYS`, to `getSettings` (numeric,
  fallback to default) and to `updateSettings` validation (integer,
  `>= 0`, `<= 2147483647`).
- `updateSettingsAction` parses `fieldRentShekels` with the existing money
  regex and stores agorot. `SettingsForm` gets a "Monthly field rent (₪)"
  input with a hint that Money uses it as the default and each month can
  override it.
- New copy in all three locales: `admin.settings.fieldRent`,
  `admin.settings.fieldRentHint`.

### Money — default rent and per-month override

- `monthSummary` uses the stored `expenses` row for the month when present;
  otherwise it falls back to `settings.fieldRentAgorot`. `differenceAgorot`
  and the dashboard pot therefore reflect the default without a saved row.
- `MoneySummary` receives `month` (the page already declares it) and renders
  a hidden `month` input. This is the actual bug: without it
  `setExpenseAction` always returns `INVALID_MONTH`. The rent input defaults
  to the effective rent for the month; saving writes that month's override.
- The member balance rows use the same nickname-first display as the roster:
  `member.nickname?.trim() || member.name`.
- Optional hint copy `admin.money.expenseHint` explaining the default.

### Money buttons

- Add an optional `size?: 'sm' | 'md'` to `SubmitButton`, defaulting to the
  current look. Use `size="sm"` for "Mark paid" and "Send reminder" so all
  three actions match the `Button size="sm"` "Record payment".

## Constraints

- No schema or migration changes.
- New copy in `messages/{he,en,es}.json`; Hebrew is RTL.
- Logical Tailwind utilities only (`ms-`/`me-`/…); `tests/unit/rtl.test.ts`
  enforces this.
- Domain functions keep their `Result`/`ok`/`err` style.

## Tests

- Update `tests/domain/settings.test.ts` for the new default and add
  field-rent validation/persistence cases.
- Extend `tests/domain/billing.test.ts`: month without an expense row uses
  the settings default; an explicit `setMonthlyExpense` row still wins.
- Extend `tests/domain/adminMatchPage.test.tsx`: played match renders zero
  copy cards; roster rows receive attendance and no charges.
- Extend `tests/domain/adminMatchesPage.test.tsx` for the upcoming section.
- Add a small render check that `MoneySummary` emits a hidden `month` input.

## Left to the builder

- Exact layout/spacing of the two archive sections and the inline attendance
  toggles, using existing UI components.
- Whether to delete the now-unused `AttendanceList` / `DeleteMatchForm`
  component files or leave them; deleting is fine if nothing imports them.
