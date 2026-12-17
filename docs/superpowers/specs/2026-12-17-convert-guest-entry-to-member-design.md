# Convert guest entries to member history — Design

**Date:** 2026-12-17
**Status:** Awaiting approval

## Intent

A guest who used to be a named guest entry may later become a full member.
The admin needs to attach those past guest entries to the member's account
so the matches count as member matches: charges are created for played or
locked matches and the member receives them on their monthly bill. Money
already recorded as guest payments moves to the member as paid credit, so
nothing is double-counted.

The admin finds the person's guest entries from a dedicated conversion page
per member and ticks the matches to convert. The list is sorted by guest
name then host so a later feature can group by guest name + inviter without
changing the data model.

## Goals

- From `/admin/members`, reach a conversion page for any member.
- On that page, list confirmed guest entries (non-cancelled matches) and let
  the admin tick one or more entries to convert to the displayed active
  member.
- Converted entries become normal member entries for that member on those
  matches; attendance and other entry fields stay on the same row.
- For matches already locked or played, create the member's charge for that
  match (same amount and billing month as normal lock-time charges).
- Transfer active guest payments: refund each guest payment and record the
  same amount as a member payment allocated to the match's billing month.
- Audit every conversion and every transferred payment/refund.
- All selected entries convert atomically or none do.

## Non-goals

- Grouping selected entries by guest name + host in this change (the list is
  sorted for it, grouping is a later UI change).
- Creating a member account inline; the member must already exist as active.
- Converting cancelled matches or non-confirmed entries.
- Changing candidate records that point at the converted entry.

## Approaches

1. Convert button on each guest roster row on the admin match page.
2. Convert form inside the Guest payments card.
3. **Dedicated conversion page per member from `/admin/members` (chosen).**
   Matches the future guest-name + host grouping use case; retroactive work
   happens in one place instead of across old match pages.

## Domain

New function in `src/domain/billing.ts`:

`convertGuestEntriesToMember(db, { actorId, memberId, entryIds, now })`

Returns `Result<{ entries: Entry[]; chargesCreated: number; transferredGuestPayments: number },
'FORBIDDEN' | 'NOT_FOUND' | 'MEMBER_NOT_FOUND' | 'TARGET_NOT_ACTIVE' | 'NOT_GUEST' | 'NOT_CONFIRMED' |
'MATCH_CANCELLED' | 'MEMBER_ALREADY_IN_MATCH' | 'NO_ENTRIES'>`.

In one transaction:

1. Deduplicate `entryIds`; empty list → `NO_ENTRIES`.
2. Resolve each entry's match and lock all distinct matches in ascending id
   order first, then lock `actorId` and `memberId` user rows in ascending id
   order, then the entries in ascending id order.
3. Actor must be admin → `FORBIDDEN`. Target member must exist → `MEMBER_NOT_FOUND`
   and be `active` → `TARGET_NOT_ACTIVE`.
4. Lock and validate all entries before any write:
   - entry exists → `NOT_FOUND`;
   - `kind === 'guest'` → `NOT_GUEST`;
   - `status === 'confirmed'` → `NOT_CONFIRMED`;
   - match not cancelled → `MATCH_CANCELLED`;
   - target member has no existing entry row on that match, and two selected
     entries do not share a match → `MEMBER_ALREADY_IN_MATCH`.
5. For each entry, update it to `kind = 'member'`, `memberId`, clearing
   `guestName` and `hostMemberId`, keeping status, attendance and timestamps
   except `updatedAt = now`.
6. For each distinct locked/played match, call `chargeAddedMember(tx, match,
   memberId, now)` once so the member gets that match's charge and any credit
   is allocated (normal lock rules: scheduled matches charge later at lock).
7. For each active guest payment (`kind = 'payment'`, no refund with
   `refundOfId` pointing at it), refund it through the existing
   `insertGuestRefund` with note "converted to member", then insert a member
   `payments` row for the same amount (`method = 'other'`, note names the
   source, `paidAt = original.paidAt`, `recordedBy = actorId`) and allocate
   it to the match's `billingMonth` up to that month's outstanding charged
   debt, then call `allocateAvailableCredit` for any remainder.
8. Audit `entry.convert_to_member` per entry with guest name, host id and match
   id, plus `guest_payment.refund` and `payment.record` for each transfer.

Already refunded guest payments stay untouched. Guest payment history rows
remain in place for the ledger; the converted entry no longer appears in the
guest payment card because it is no longer a guest.

## Action and UI

- New server action `convertGuestEntriesAction` in `src/app/actions/admin.ts`
  reading `memberId` and repeated `entryId` values, calling the domain
  function with the signed-in admin, then revalidating `/admin/members`,
  `/admin`, `/admin/money`, `/bill`, and the affected match pages.
- New route `src/app/admin/members/[memberId]/guest-entries/page.tsx` (admin
  only): shows the member's name and a form listing confirmed guest entries
  for non-cancelled matches that the member does not already have an entry
  for, sorted by guest name, host name, then match date. Each row shows guest
  name, host, match date and whether it already has an active guest payment,
  with a checkbox. Submit converts the ticked entries to that member.
- Add a link on each member card in `/admin/members` to that page (for active
  members). No new link for inactive members.

## i18n and errors

- Add copy keys under `admin.members.guestEntries.*` in `he`, `en`, `es`.
- Add error codes `MEMBER_ALREADY_IN_MATCH` and `NO_ENTRIES` with copy in all
  three locales. Reuse `FORBIDDEN`, `NOT_FOUND`, `MEMBER_NOT_FOUND`,
  `TARGET_NOT_ACTIVE`, `NOT_GUEST`, `NOT_CONFIRMED`, `MATCH_CANCELLED`.

## Tests

- `tests/domain/convertGuestEntries.test.ts`:
  - converts one or multiple entries atomically, preserves attendance;
  - scheduled match creates no charge yet, locked/played creates charge in
    the match's billing month;
  - active guest payment becomes refund + member payment allocated to that
    month, leaving the bill paid; already refunded payment is untouched;
  - validation failures leave everything unchanged (cancelled, withdrawn,
    non-guest, target already in match, inactive target, non-admin);
  - audit rows written.
- Page test for `/admin/members/[memberId]/guest-entries` and member card link.
- Existing billing/balance tests still pass.

## Calls made in this document (may veto)

- Conversion page is a new route linked from the member card, not inline on
  `/admin/members`.
- Only active members can be conversion targets.
- Any entry row already holding the target member on a match (even a stale
  declined/removed row), or two selected guest entries on the same match,
  blocks conversion with `MEMBER_ALREADY_IN_MATCH` rather than merging or
  deleting history.
- Upcoming scheduled matches can also be converted; charges wait for lock.
- Transferred guest payments keep their original `paidAt` and use method
  `other`.
