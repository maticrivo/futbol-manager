# Previous-month balance on member bill — design

## Intent

When a billing month rolls over, members should still clearly see and be able to pay unpaid balances from earlier months.

## Behavior

- Add previous-month outstanding balances per billing month: for months before the current billing month, charged charges minus payment allocations for that month, including only positive remainders, ordered oldest to newest.
- The member bill summary shows a **Previous balance** total with a per-month breakdown (billing month and remaining amount) when any previous balance exists.
- The bill's due total becomes current-month due plus previous-month total; the due badge, large total, Paybox visibility and **Total including guests** all use that combined total.
- Current-month charges/payments lists and guest section remain scoped to the current month.
- Billing logic, allocations and admin money totals are unchanged.

## Technical shape

- New read-only domain function in `src/domain/billing.ts` returning previous months' unpaid balances for a member before a given month.
- Bill page fetches it in parallel, computes combined totals, and renders the summary/breakdown.
- Copy added in all three locales; domain and page tests cover accumulation, allocation reduction, ordering, combined due/Paybox/guest totals.

## Non-goals

- Changing oldest-debt-first payment allocation.
- Carrying previous balances into the admin Money monthly summary.
- Showing previous-month individual match charges or guest lists.
