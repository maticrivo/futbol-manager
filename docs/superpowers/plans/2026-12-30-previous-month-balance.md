# Previous-Month Balance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show unpaid balances from months before the current billing month on the member bill and include them in total due and Paybox eligibility.

**Architecture:** Add a read-only domain query that computes each prior month’s charged total minus payment allocations and returns positive remainders. The bill page loads it with current-month bill/guests, shows a previous-balance breakdown, and uses combined totals for due, Paybox and including-guests.

**Tech Stack:** Next.js App Router server components, Drizzle/Postgres, next-intl, Tailwind UI primitives, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-30-previous-month-balance-design.md`

## Global Constraints

- Money is integer agorot; format with `formatMoney(agorot, locale)` from `src/lib/time.ts`.
- Copy goes in `messages/{he,en,es}.json`; use logical Tailwind utilities only.
- Start Postgres before tests. Tests use `resetDb()`.
- No schema changes, no changes to payment allocation logic or admin monthly summaries.

## Review Focus

- A prior month with charges fully paid off must not appear in the previous-balance list.
- Waived charges must not count toward previous balance.
- Previous months must be ordered oldest to newest and exclude the current/future month.
- The combined total due must include previous balance, and Paybox must show when only previous balance is owed.
- Total including guests must add current-month guest estimate on top of combined current + previous due.

---

### Task 1: Previous month balances domain query

**Files:**
- Modify: `src/domain/billing.ts`
- Test: `tests/domain/billing.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type PreviousMonthBalance = {
    billingMonth: string
    amountAgorot: number
  }
  export async function listPreviousMonthBalances(
    db: Db, memberId: string, beforeMonth: string,
  ): Promise<PreviousMonthBalance[]>
  ```
  Returns months with positive `charged - allocated` for `charges.status = 'charged'` and `billingMonth < beforeMonth`, ascending by `billingMonth`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/domain/billing.test.ts` (add `listPreviousMonthBalances` to the billing import):

```ts
it('lists previous months with remaining unpaid balances and omits settled or waived months', async () => {
  const { adminId, memberId } = await setupMember()
  await addCharge(memberId, '2026-10', 2500, '10')
  await testDb.update(charges).set({ status: 'waived' }).where(eq(charges.billingMonth, '2026-10'))
  await addCharge(memberId, '2026-11', 3500, '12')
  await addCharge(memberId, '2026-12', 5000, '12')
  await addCharge(memberId, '2027-01', 3000, '05')

  await recordPayment(testDb, { actorId: adminId, memberId, amountAgorot: 4000, paidAt: now, method: 'cash' })

  expect(await listPreviousMonthBalances(testDb, memberId, '2027-01')).toEqual([
    { billingMonth: '2026-12', amountAgorot: 4500 },
  ])
})

it('orders multiple previous balances oldest first and excludes the current month', async () => {
  const { memberId } = await setupMember()
  await addCharge(memberId, '2026-10', 2000, '10')
  await addCharge(memberId, '2026-11', 3000, '10')
  await addCharge(memberId, '2026-12', 4000, '10')
  await addCharge(memberId, '2026-09', 5000, '10')
  await testDb.update(charges).set({ status: 'waived' }).where(eq(charges.billingMonth, '2026-09'))

  expect(await listPreviousMonthBalances(testDb, memberId, '2027-01')).toEqual([
    { billingMonth: '2026-10', amountAgorot: 2000 },
    { billingMonth: '2026-11', amountAgorot: 3000 },
    { billingMonth: '2026-12', amountAgorot: 4000 },
  ])
  expect(await listPreviousMonthBalances(testDb, memberId, '2026-12')).toEqual([
    { billingMonth: '2026-10', amountAgorot: 2000 },
    { billingMonth: '2026-11', amountAgorot: 3000 },
  ])
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/domain/billing.test.ts -t "previous months|previous balances"`
Expected: FAIL because `listPreviousMonthBalances` is not exported.

- [ ] **Step 3: Implement the query**

In `src/domain/billing.ts`, add `lt` to the drizzle import and implement `listPreviousMonthBalances`:
- Charged totals: select `billingMonth` and `sum(charges.amountAgorot)` from `charges` where member id matches, status is `charged`, `billingMonth < beforeMonth`; group and order by `billingMonth`.
- Allocated totals: select `paymentAllocations.billingMonth` and `sum(paymentAllocations.amountAgorot)` from `paymentAllocations` inner-joined to `payments` where member id matches and `paymentAllocations.billingMonth < beforeMonth`; group by month.
- Map months to `Number(charged) - Number(allocated ?? 0)`, keep positive, and return `{ billingMonth, amountAgorot }` in ascending month order.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/domain/billing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/billing.ts tests/domain/billing.test.ts
git commit -m "Add previous month balances query"
```

---

### Task 2: Show previous balance breakdown and combined totals on bill

**Files:**
- Modify: `src/app/bill/page.tsx`, `messages/he.json`, `messages/en.json`, `messages/es.json`
- Test: `tests/domain/billPage.test.ts`

**Interfaces:**
- Consumes `listPreviousMonthBalances(db, member.id, month)` and `PreviousMonthBalance[]`.
- Computes `previousBalanceAgorot`, `totalDueAgorot = bill.dueAgorot + previousBalanceAgorot`, and `totalIncludingGuestsAgorot = totalDueAgorot + guestsDueAgorot`.
- Summary badge, large due text, Paybox condition use `totalDueAgorot`; including-guests line uses `totalIncludingGuestsAgorot`. When previous balances exist, renders a section titled `bill.previousBalance` with each month row (`billingMonth` and formatted amount).

- [ ] **Step 1: Update copy in all locales**

In `messages/{en,he,es}.json`:
- `bill.due`: en `"Total due: <bidi>{amount}</bidi>"`, he `"סה״כ לתשלום: <bidi>{amount}</bidi>"`, es `"Total a pagar: <bidi>{amount}</bidi>"`
- `bill.settled`: en `"Nothing due."`, he `"אין יתרה לתשלום."`, es `"No hay nada pendiente."`
- Add `bill.previousBalance`: en `"Previous balance: <bidi>{amount}</bidi>"`, he `"יתרה מחודשים קודמים: <bidi>{amount}</bidi>"`, es `"Saldo de meses anteriores: <bidi>{amount}</bidi>"`

- [ ] **Step 2: Write the failing page test**

In `tests/domain/billPage.test.ts`, add imports `DateTime` from `luxon` and `TZ` from `@/lib/time`, then:

```ts
it('shows previous balance breakdown, carries it into total due, Paybox and including guests', async () => {
  const member = await signInMember()
  await configurePaybox()
  const nowJerusalem = DateTime.fromJSDate(new Date(), { zone: TZ })
  const prevMonth = nowJerusalem.minus({ months: 1 }).toFormat('yyyy-MM')
  const curMonth = billingMonthOf(new Date())
  const prevMatch = await createMatchForDate(testDb, `${prevMonth}-15`)
  await testDb.insert(charges).values({
    matchId: prevMatch.id, memberId: member.id, billingMonth: prevMonth, amountAgorot: 4000,
  })
  const guestMatch = await createMatchForDate(testDb, `${curMonth}-16`)
  await testDb.insert(entries).values({
    matchId: guestMatch.id, kind: 'guest', guestName: 'Unpaid Guest', hostMemberId: member.id, status: 'confirmed',
  })

  const html = renderToStaticMarkup(await BillPage())

  expect(html).toContain('previousBalance')
  expect(html).toContain(prevMonth)
  expect(html).toContain(formatMoney(4000, 'en'))
  expect(html).toContain(`due:${formatMoney(4000, 'en')}`)
  expect(html).toContain(`includingGuests:${formatMoney(4000 + guestMatch.costAgorot, 'en')}`)
  expect(html).toContain('href="https://link.payboxapp.com/group"')
})

it('hides the previous balance section when there is none', async () => {
  await signInMember()
  const html = renderToStaticMarkup(await BillPage())
  expect(html).not.toContain('previousBalance')
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/domain/billPage.test.ts -t "previous balance"`
Expected: FAIL because previous balance section and carried total are missing.

- [ ] **Step 4: Implement on `BillPage`**

Fetch `listPreviousMonthBalances(db, member.id, month)` in the existing `Promise.all`. Compute:
```ts
const previousBalanceAgorot = previousBalances.reduce((total, row) => total + row.amountAgorot, 0)
const totalDueAgorot = bill.dueAgorot + previousBalanceAgorot
const totalIncludingGuestsAgorot = totalDueAgorot + guestsDueAgorot
```
Use `totalDueAgorot` for the badge/settled check, large due text, and Paybox condition. Use `totalIncludingGuestsAgorot` for the including-guests line. When `previousBalances.length > 0`, render in the summary card:
```tsx
<div className="space-y-2 pt-2 border-t border-line">
  <p className="text-sm font-medium text-ink">
    {t.rich('previousBalance', { amount: formatMoney(previousBalanceAgorot, member.locale), bidi })}
  </p>
  <ul className="space-y-1 text-sm text-muted">
    {previousBalances.map(row => (
      <li key={row.billingMonth} className="flex flex-wrap items-center justify-between gap-2">
        <bdi>{row.billingMonth}</bdi>
        <bdi className="font-medium text-ink">{formatMoney(row.amountAgorot, member.locale)}</bdi>
      </li>
    ))}
  </ul>
</div>
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/domain/billPage.test.ts`
Expected: PASS.

- [ ] **Step 6: Run full verification and commit**

Run: `npx tsc --noEmit && npm run lint && npm test`

```bash
git add src/app/bill/page.tsx messages/he.json messages/en.json messages/es.json tests/domain/billPage.test.ts
git commit -m "Show previous month balances on member bill"
```
