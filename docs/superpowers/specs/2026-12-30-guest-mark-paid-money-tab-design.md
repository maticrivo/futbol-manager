# Mark guest paid from admin Money tab — design

## Intent

Admins want to record a guest payment directly from the admin Money tab instead of opening the guest's match page.

## Behavior

- Each admin guest row whose payment is not active (unpaid or refunded) and whose match is not cancelled shows a one-click **Mark paid** button.
- Clicking it records a guest payment for the match's full cost, dated now, with no note, using the existing guest-payment domain logic.
- Paid rows and member-bill rows show no button.
- The match page remains available for custom amounts, notes and refunds.
- Recording/refunding guest payments revalidates the admin Money and member bill pages so the list reflects the new state.

## Technical shape

- Extend the monthly guest query with the match's cost and status.
- Add a small client form component that reuses `recordGuestPaymentAction`, with new `guests.markPaid`/`guests.markingPaid` copy in all three locales.
- Render it from `GuestPaymentsList` in admin mode; update action revalidation paths.
- Tests cover query fields, button visibility/states and revalidation.

## Additional tweaks

- The member **Mark paid** button records its payment with method **PayBox** instead of cash.
- The member bill shows a display-only **total including guests**: the member's own due for the current month plus the match cost of confirmed guests they invited this month whose guest payment is not active (unpaid/refunded), excluding cancelled matches. Paid guests do not add to the estimate. Member balances, dues and admin money totals stay unchanged.

## Non-goals

- Inline editable amount/note fields on the Money tab.
- Recording/refunding from the member bill.
- Making hosts financially responsible for guests.
