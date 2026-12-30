# Guest Mark Paid on Admin Money Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins record a guest's match-cost payment with one click from the admin Money page.

**Architecture:** Extend the monthly guest query with match cost and status, render a small client form in admin mode that reuses `recordGuestPaymentAction`, and revalidate the money/bill pages after guest payment mutations.

**Tech Stack:** Next.js App Router server components, Drizzle/Postgres, next-intl, Tailwind UI primitives, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-30-guest-mark-paid-money-tab-design.md`

## Global Constraints

- Money is integer agorot; format with `formatMoney(agorot, locale)` and dates with `formatMatchDate(date, locale)` from `src/lib/time.ts`.
- Copy goes in `messages/{he,en,es}.json`; use logical Tailwind utilities only (no `ml-`/`mr-`/`pl-`/`pr-`).
- Start Postgres before any test run. Tests use `resetDb()`.
- No schema changes and no changes to guest-payment domain rules.
- Actions call `requireAdmin` and `revalidatePath`; admin only can mark guest paid.

## Review Focus

- Paid guests and members viewing their own bill must not see a Mark paid button.
- Guests on cancelled matches must not show Mark paid; recorded/refunded guests on played matches may.
- Mark paid must send the match cost (in shekels with two decimals) and the guest's entry/match ids to the existing action.
- After recording or refunding a guest payment, admin Money and member bill pages must be revalidated.
- The monthly query must still include unpaid guests and payment states unchanged.

---

### Task 1: Extend monthly guest entries with match cost and status

**Files:**
- Modify: `src/domain/billing.ts`
- Test: `tests/domain/billing.test.ts`

**Interfaces:**
- Produces on `MonthlyGuestEntry`:
  ```ts
  matchCostAgorot: number
  matchStatus: 'scheduled' | 'locked' | 'played' | 'cancelled'
  ```
  (`matchStatus` typed as `(typeof matches.$inferSelect)['status']`).

- [ ] **Step 1: Write the failing test**

In `tests/domain/billing.test.ts`, in the first monthly guest test after the existing row assertions add:

```ts
expect(rows[0]).toMatchObject({ matchCostAgorot: march.costAgorot, matchStatus: 'scheduled' })
expect(rows).toHaveLength(3)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/domain/billing.test.ts -t "lists confirmed guest entries"`
Expected: FAIL because `matchCostAgorot`/`matchStatus` are undefined.

- [ ] **Step 3: Implement the fields**

In `listMonthlyGuestEntries`, select `matchCostAgorot: matches.costAgorot` and `matchStatus: matches.status`; include them on each returned `MonthlyGuestEntry`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/domain/billing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/billing.ts tests/domain/billing.test.ts
git commit -m "Include match cost and status in monthly guest entries"
```

---

### Task 2: Mark-paid form in admin guest rows

**Files:**
- Create: `src/components/GuestMarkPaidForm.tsx`
- Modify: `src/components/GuestPaymentsList.tsx`, `messages/he.json`, `messages/en.json`, `messages/es.json`
- Test: `tests/unit/guestPaymentsList.test.tsx`

**Interfaces:**
- Consumes `MonthlyGuestEntry` and `recordGuestPaymentAction`.
- Produces client component:
  ```ts
  export default function GuestMarkPaidForm(props: {
    matchId: number
    entryId: number
    costShekels: string
  }): React.JSX.Element
  ```
  Renders a form posting hidden `matchId`, `entryId`, `amountShekels={costShekels}` with `SubmitButton` label `guests.markPaid` and pending `guests.markingPaid`, plus inline error text for failed actions.
- `GuestPaymentsList` renders this form for admin rows when `guest.status !== 'paid' && guest.matchStatus !== 'cancelled'`, passing `(guest.matchCostAgorot / 100).toFixed(2)`.

- [ ] **Step 1: Add copy in all locales**

Add under `guests` in each file:
- en: `"markPaid": "Mark paid"`, `"markingPaid": "Recording…"`
- he: `"markPaid": "סמן כשולם"`, `"markingPaid": "רושם…"`
- es: `"markPaid": "Marcar como pagado"`, `"markingPaid": "Registrando…"`

- [ ] **Step 2: Write the failing component tests**

In `tests/unit/guestPaymentsList.test.tsx`:
- Mock `next-intl` with `useTranslations` returning prefixed keys (root and namespaced) and `has: () => true`, and mock `@/app/actions/admin` with `recordGuestPaymentAction: vi.fn()`.
- Add `matchCostAgorot: 3500, matchStatus: 'scheduled'` to `base`.

Add assertions/tests:

```tsx
it('shows Mark paid only for unpaid or refunded admin guests on active matches', async () => {
  const html = renderToStaticMarkup(await GuestPaymentsList({ guests, locale: 'en', mode: 'admin', totalAgorot: 3500 }))
  expect((html.match(/guests\.markPaid/g) ?? [])).toHaveLength(2)
  expect(html.match(/name="amountShekels" value="35\.00"/g)).toHaveLength(2)
  expect(html).toContain('name="entryId" value="2"')
})

it('hides Mark paid for cancelled matches', async () => {
  const html = renderToStaticMarkup(await GuestPaymentsList({
    guests: [{ ...guests[2], matchStatus: 'cancelled' }], locale: 'en', mode: 'admin',
  }))
  expect(html).not.toContain('guests.markPaid')
})
```

Also assert the existing member-mode test does not contain `guests.markPaid`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `npx vitest run tests/unit/guestPaymentsList.test.tsx`
Expected: FAIL because `guests.markPaid` is absent.

- [ ] **Step 4: Implement `GuestMarkPaidForm` and wire it in `GuestPaymentsList`**

Implement the client form with `useActionState`, `useTranslations('guests')` for labels, `useTranslations()` for `errors.*`, and `SubmitButton` size `sm`. Render it in admin rows after the status badge (or in the metadata row) under the eligibility condition above.

- [ ] **Step 5: Run tests and i18n check**

Run: `npx vitest run tests/unit/guestPaymentsList.test.tsx && npm run check:i18n`
Expected: PASS and 0 missing keys.

- [ ] **Step 6: Commit**

```bash
git add src/components/GuestMarkPaidForm.tsx src/components/GuestPaymentsList.tsx messages/he.json messages/en.json messages/es.json tests/unit/guestPaymentsList.test.tsx
git commit -m "Add mark paid action to admin guest rows"
```

---

### Task 3: Revalidate money and bill after guest payment changes

**Files:**
- Modify: `src/app/actions/admin.ts`
- Test: `tests/domain/adminMatchActions.test.ts`

- [ ] **Step 1: Write the failing assertions**

In `tests/domain/adminMatchActions.test.ts`'s `recordGuestPaymentAction then refundGuestPaymentAction` test, after record expect:

```ts
expect(revalidatePath).toHaveBeenCalledWith('/admin/money')
expect(revalidatePath).toHaveBeenCalledWith('/bill')
```

Then `vi.mocked(revalidatePath).mockClear()` before refund and assert both paths again after refund.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/domain/adminMatchActions.test.ts -t "recordGuestPaymentAction"`
Expected: FAIL because `/admin/money` and `/bill` are not revalidated.

- [ ] **Step 3: Implement revalidation**

In `recordGuestPaymentAction` and `refundGuestPaymentAction`, add `revalidatePath('/admin/money')` and `revalidatePath('/bill')` alongside `revalidateMatch(matchId)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/domain/adminMatchActions.test.ts`
Expected: PASS.

- [ ] **Step 5: Run full verification and commit**

Run: `npx tsc --noEmit && npm run lint && npm test`

```bash
git add src/app/actions/admin.ts tests/domain/adminMatchActions.test.ts
git commit -m "Revalidate money and bill after guest payment changes"
```

---

### Task 4: Member Mark paid uses PayBox

**Files:**
- Modify: `src/components/BalanceTable.tsx`
- Test: `tests/unit/balanceTable.test.tsx`

- [ ] **Step 1: Write the failing test**

In `tests/unit/balanceTable.test.tsx`, add:

```tsx
it('records the Mark paid button as a paybox payment', () => {
  const html = renderToStaticMarkup(<BalanceTable rows={[row([])]} />)
  expect(html).toContain('name="method" value="paybox"')
  expect(html).not.toContain('name="method" value="cash"')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/unit/balanceTable.test.tsx -t "paybox payment"`
Expected: FAIL because the hidden method value is `cash`.

- [ ] **Step 3: Implement the method change**

In `BalanceTable`'s Mark paid form, change the hidden `method` input value from `cash` to `paybox`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/unit/balanceTable.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/BalanceTable.tsx tests/unit/balanceTable.test.tsx
git commit -m "Default member mark paid to PayBox"
```

---

### Task 5: Member bill total including invited guests

**Files:**
- Modify: `src/app/bill/page.tsx`, `messages/he.json`, `messages/en.json`, `messages/es.json`
- Test: `tests/domain/billPage.test.ts`

**Interfaces:**
- Consumes `guests: MonthlyGuestEntry[]` already fetched in `BillPage`.
- Computes `guestsDueAgorot` as the sum of `matchCostAgorot` for guests where `matchStatus !== 'cancelled' && status !== 'paid'`, and `totalIncludingGuestsAgorot = bill.dueAgorot + guestsDueAgorot`.
- Shows a line on the bill summary card with label `bill.includingGuests` and `formatMoney(totalIncludingGuestsAgorot, member.locale)` when `guests.length > 0`.

- [ ] **Step 1: Add copy in all locales**

Add under `bill`:
- en: `"includingGuests": "Total including guests: <bidi>{amount}</bidi>"`
- he: `"includingGuests": "סה״כ כולל אורחים: <bidi>{amount}</bidi>"`
- es: `"includingGuests": "Total con invitados: <bidi>{amount}</bidi>"`

- [ ] **Step 2: Write the failing test**

In `tests/domain/billPage.test.ts`, add:

```ts
it('shows the total including unpaid invited guests on the bill', async () => {
  const member = await signInMember(3500)
  const other = (await createMember(testDb, { name: 'Other', email: 'other@example.com' })).member
  const match = await createMatchForDate(testDb, `${billingMonthOf(new Date())}-16`)
  await testDb.insert(entries).values([
    { matchId: match.id, kind: 'guest', guestName: 'Unpaid Guest', hostMemberId: member.id, status: 'confirmed' },
    { matchId: match.id, kind: 'guest', guestName: 'Other Guest', hostMemberId: other.id, status: 'confirmed' },
  ])

  const html = renderToStaticMarkup(await BillPage())

  expect(html).toContain('includingGuests')
  expect(html).toContain(formatMoney(3500 + match.costAgorot, 'en'))
})
```

Import `formatMoney` from `@/lib/time` in that test. Also add an assertion in `shows only the signed-in member’s invited guests` (or a new test) that a paid guest does not add to the including-guests total, and a cancelled-match guest does not.

- [ ] **Step 3: Run tests to verify they fail**

Run: `npx vitest run tests/domain/billPage.test.ts -t "including unpaid invited guests"`
Expected: FAIL because the line is missing.

- [ ] **Step 4: Implement the display**

In `src/app/bill/page.tsx`, compute `guestsDueAgorot` and `totalIncludingGuestsAgorot` from `guests` and `bill.dueAgorot`. Render a `Text`-equivalent `<p>` line in the summary card when `guests.length > 0`:

```tsx
{t.rich('includingGuests', { amount: formatMoney(totalIncludingGuestsAgorot, member.locale), bidi })}
```

Do not change `memberBill`, allocations, balance or due calculations.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/domain/billPage.test.ts`
Expected: PASS.

- [ ] **Step 6: Run full verification and commit**

Run: `npx tsc --noEmit && npm run lint && npm test`

```bash
git add src/app/bill/page.tsx messages/he.json messages/en.json messages/es.json tests/domain/billPage.test.ts
git commit -m "Show member bill total including invited guests"
```
