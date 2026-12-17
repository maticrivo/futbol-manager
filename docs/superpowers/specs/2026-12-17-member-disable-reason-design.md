# Member Disable Reason — Design

Date: 2026-12-17
Status: approved

## Intent

When an admin disables a member, other admins should be able to see why. The
reason is optional free text, entered in a confirmation-style modal like the
withdraw-reason prompt.

## Goals

- Disabling an active or pending member opens a modal with an optional reason
  text box, Cancel, and Disable.
- Leaving the reason empty disables the member normally.
- Admins see the reason on the disabled member's card on `/admin/members`.
- Re-enabling clears the reason; the audit log keeps the history.
- Server validates the reason at the trust boundary.

## Non-goals

- Editing the reason after disabling.
- Showing the reason to the disabled member or on non-admin pages.
- Preset reason options.

## Approaches

1. **Inline text box next to Disable (rejected).** Smallest diff, but clutters
   the action row and differs from the existing withdraw prompt the user asked
   to match.
2. **Modal on Disable click (chosen).** Mirrors `ReasonPrompt`: fixed overlay,
   dialog role, form via `useActionState`, Cancel/Disable buttons. Keeps the
   members list clean.
3. **Store only in audit log (rejected).** No migration, but audit isn't
   shown on the member card and reading it requires the audit page.

## Design

- **Schema:** `user.disabled_reason` (`varchar(255)`, nullable) + Drizzle
  migration.
- **Domain:** `setMemberStatus(db, actorId, memberId, status, reason?)`.
  Trim the reason; empty becomes `null`. For `status === 'disabled'`, an
  over-255-character reason returns `INVALID_REASON`; otherwise save it. For
  any other status, store `null`. Include the reason in the `member.status`
  audit detail.
- **Action:** `setMemberStatusAction` reads the optional `reason` field and
  passes it to the domain.
- **UI:** `MemberActions` opens a modal when Disable is clicked (active and
  pending states). The modal posts `memberId`, `status=disabled`, and `reason`
  to `statusAction`; it shows `INVALID_REASON` inline if returned, and closes
  when the revalidated status is no longer active/pending. `MemberActions` is
  already `'use client'`, so local `useState` controls the modal. A `disabled`
  member's card shows `reason` under the badges when non-null.
- **Translations:** `admin.members.disableReasonTitle`, `disableReasonLabel`,
  `disableReasonPlaceholder`, `disabledReason`; error reuses existing
  `errors.INVALID_REASON`. Add to `he`, `en`, `es`.

## Tests

- Domain: disabling stores the trimmed reason and audits it; empty reason stores
  null; over-long reason returns `INVALID_REASON`; re-enabling clears the reason;
  active/pending status ignores a reason.
- Action: passes the reason form field through; rejects over-long reason with
  `INVALID_REASON`.
