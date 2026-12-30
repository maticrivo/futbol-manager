# Guest payments views — design

## Intent

Admins need to see the month's guest payments and which member invited each guest.
Members need to see their own invited guests' payment status on their monthly bill.

## Scope

- Admin Money page: add a guest section for the selected month.
- Member bill page: add a guests section when the member invited at least one guest this month.
- Read-only: no changes to billing, charges, allocations or payment recording.

## Behavior

- A guest belongs to a billing month when its match kickoff falls in that month (same attribution as `monthSummary`).
- Only confirmed guest entries are listed ("all invited guests"), including guests with no recorded payment.
- Each guest row shows guest name, match date, host name (admin page only) and payment state derived from `guest_payments`: paid amount for an active payment, refunded (with amount), or not paid. Refunds are attributed to the match's month, matching the summary.
- Admin section appears below the member balance table and includes the month's guest total.
- Member bill section shows only guests where `hostMemberId` is the signed-in member, and only when at least one exists. It is informational and does not change `dueAgorot`.

## Technical shape

- New domain query in `src/domain/billing.ts` returning guest entries for a month, optionally filtered by host member id, with host display name and guest payment rows.
- Reusable server component rendering the guest rows for both pages.
- Copy in `messages/{he,en,es}.json`.
- Domain tests for month attribution, confirmed-only filtering, host filtering and payment states; page/render tests as appropriate.

## Non-goals

- Showing guest sections for past months on the member bill (bill page remains current month only).
- Changing guest payment recording, refunds or member dues.
