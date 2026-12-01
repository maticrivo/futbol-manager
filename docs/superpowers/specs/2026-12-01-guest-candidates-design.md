# Guest candidates with admin approval — Design

**Date:** 2026-12-01
**Status:** Draft for approval
**Issue:** [maticrivo/futbol-manager#3](https://github.com/maticrivo/futbol-manager/issues/3)

## Intent

Today any member can add a named guest once the guest phase opens (Monday
14:00), and the guest enters the roster immediately if a spot is free. In
practice Uri handles guests by hand: people send him names and he decides who
plays and when.

This change makes that manual control explicit. Members **propose guest
candidates** from the moment member sign-up opens (Friday 09:00). A candidate
never occupies a spot and never enters on its own. Admins see every candidate,
decide in arrival order or otherwise, and only then does the guest become a
normal guest entry. Members see only their own proposals.

This is the first step. Automatic promotion of candidates when a spot frees or
when the guest phase opens is explicitly out of scope.

## Decisions made with the partner

1. **Every guest goes through the candidate list.** The direct
   add-guest path is removed, not kept beside the list. No guest enters without
   an admin decision.
2. **Approval opens at `guestPhaseAt`.** Candidates can be proposed from
   `signupOpensAt`, but admins cannot approve until Monday 14:00. Rejection is
   not gated: an admin can reject a pending candidate as soon as it exists.
3. **Approval when the roster is full puts the guest in the queue.** Pre-lock,
   approval creates a confirmed guest entry if a spot is free and a queued
   guest entry if not. The existing queue/offer flow then applies. Post-lock,
   approval is an admin override and creates a confirmed entry over capacity.
4. **Admins may still decide after lock.** Pending candidates remain actionable
   after `lockAt` and before the match is played or cancelled. A post-lock
   approval requires a reason, matching other post-lock roster edits, and is
   audited.
5. **Decision pushes.** The proposer gets a toggleable push when their
   candidate is approved onto the roster, approved onto the waiting list, or
   rejected.
6. **No admin on-behalf proposals.** When someone sends an admin a guest name
   directly, the admin asks that member to propose it in the app. There is no
   admin form that proposes for another member, and no separate admin
   direct-add path. An admin who is bringing a guest uses the normal member
   form as the proposer and host.

## Goals

- Let an active member propose a named guest candidate for the upcoming match
  from `signupOpensAt`.
- Keep candidates private: a member sees only their own; admins see all.
- Preserve arrival order as a reference for admins, not a rule.
- Give admins explicit Approve / Reject actions, with the phase and capacity
  rules above.
- Let the proposer withdraw a candidate while it is still pending.
- Notify the proposer of the decision, once, through a new toggleable push
  category.
- Remove the direct add-guest path so "nobody enters alone" is true in the
  product.
- Keep all existing guest mechanics after approval: guests share the 14 spots,
  the host owns the guest, guest payments and removal work unchanged.

## Non-goals

- Automatic promotion of pending candidates when a spot frees, when the guest
  phase opens, or at lock.
- Showing the candidate list to members other than the proposer.
- Editing a guest name after proposal.
- Candidate-specific capacity or a separate guest quota.
- Notifying admins when a new candidate is proposed.
- Changing payments, attendance, or bag duty.
- Supporting guests after the match is played or cancelled.

## Anti-goals

- A pending candidate must never consume a spot or appear on the roster.
- A member must never see another member's candidates.
- No guest may enter without an admin approval (or, after approval, the normal
  queue offer/claim flow).
- Approval must never silently overfill the roster before lock.
- A retried approval/rejection must never send a second push or create a second
  entry.

## Constraints

- `guestPhaseAt`, `signupOpensAt` and `lockAt` are derived per match from
  `weekSchedule`; no new time fields are needed.
- All capacity and phase mutations run in a transaction and take locks in the
  established order: match row first, then users in ascending id order, then
  entries/candidates.
- Domain functions return `Result<T, CODE>`; expected failures are codes.
- One Drizzle migration must be committed with `drizzle/meta/*`; tests apply
  only committed migrations.
- `tests/db.ts` must list the new table so rows are truncated between tests.
- Copy must exist in `he`, `en` and `es`; `he` is RTL and layout must use
  logical utilities.
- Push is best-effort: a failure must not undo the decision.

## Approaches

1. **Dedicated `guest_candidates` table and `src/domain/guestCandidates.ts`
   (chosen).** Candidates are a separate lifecycle. Candidate rows never
   appear in capacity, queue, roster, billing or notification-recipient
   queries. Approval creates a normal `entries` row in the same transaction and
   links it. Trade-off: one migration and a small new module.
2. **Reuse `entries` with `candidate` / `rejected` statuses.** Fewer tables, but
   every existing query that filters entry statuses — capacity, roster, queue,
   charges, billing, notification recipients — would need auditing for
   candidate leakage, and proving none leaked is harder than a new table.
   Rejected.
3. **Store candidates as JSON on the match row.** No per-candidate identity,
   locking, audit trail or notification keys. Rejected.

The partner chose approach 1.

## Data model

New enum and table in `src/db/schema.ts`:

```ts
export const guestCandidateStatusEnum = pgEnum('guest_candidate_status',
  ['pending', 'approved', 'rejected', 'withdrawn'])

export const guestCandidates = pgTable('guest_candidates', {
  id: integer('id').generatedAlwaysAsIdentity().primaryKey(),
  matchId: integer('match_id').notNull().references(() => matches.id),
  proposerMemberId: text('proposer_member_id').notNull().references(() => users.id),
  guestName: varchar('guest_name', { length: 120 }).notNull(),
  status: guestCandidateStatusEnum('status').default('pending').notNull(),
  entryId: integer('entry_id').references(() => entries.id),
  decidedBy: text('decided_by').references(() => users.id),
  decidedAt: timestamp('decided_at', { withTimezone: true, precision: 3, mode: 'date' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  unique('guest_candidates_entry_id_unique').on(table.entryId),
  index('guest_candidates_match_id_status_idx').on(table.matchId, table.status),
  index('guest_candidates_proposer_match_idx').on(table.proposerMemberId, table.matchId),
])
```

- `entryId` is set only on approval and identifies the guest entry created.
- `decidedBy` / `decidedAt` are set on approval and rejection.
- `createdAt` is the arrival order.
- Duplicate guest names are allowed, consistent with the existing rule that the
  same guest name may appear more than once.

### Match deletion

`deleteMatch` (`src/domain/matches.ts`) currently removes guest payments,
charges, entries and the match. It must also delete that match's
`guest_candidates` **before** deleting entries, because `entry_id` references
`entries`. The FKs stay without `onDelete: cascade`, matching the existing
explicit deletion style. Add a deletion test covering a match with both a
pending and an approved candidate.

## Domain module: `src/domain/guestCandidates.ts`

Types:

- `GuestCandidate = typeof guestCandidates.$inferSelect`
- `GuestCandidateView = GuestCandidate & { proposerName: string | null; entryStatus: Entry['status'] | null }`

### `proposeGuestCandidate(db, { proposerMemberId, matchId, name, now })`

Returns `Result<GuestCandidate, 'MATCH_CANCELLED' | 'MATCH_FINISHED' | 'MATCH_LOCKED' | 'NOT_OPEN' | 'INVALID_NAME'>`.

In one transaction:

1. Lock the match row.
2. `cancelled` → `MATCH_CANCELLED`; `played` → `MATCH_FINISHED`.
3. `match.status !== 'scheduled' || now >= match.lockAt` → `MATCH_LOCKED`.
4. `now < match.signupOpensAt` → `NOT_OPEN`.
5. Trim the name; empty or more than 120 characters → `INVALID_NAME`.
6. Insert a `pending` candidate. No capacity check, no duplicate check.

### `withdrawGuestCandidate(db, { candidateId, actorMemberId, now })`

Returns `Result<GuestCandidate, 'NOT_FOUND' | 'NOT_OWNER' | 'CANDIDATE_NOT_PENDING' | 'MATCH_FINISHED'>`.

1. Lock the match via the candidate (match first, then candidate row).
2. Missing match or candidate → `NOT_FOUND`.
3. `candidate.proposerMemberId !== actorMemberId` → `NOT_OWNER`.
4. `candidate.status !== 'pending'` → `CANDIDATE_NOT_PENDING`.
5. Match `played` or `cancelled` → `MATCH_FINISHED`.
6. Set `withdrawn`, `updatedAt`.

Allowed after lock: a pending candidate holds no spot, so retracting is
harmless and races with an admin decision are settled by the row locks.

### `approveGuestCandidate(db, { candidateId, actorId, now, reason })`

Returns `Result<{ candidate: GuestCandidate; entry: Entry }, 'FORBIDDEN' | 'NOT_FOUND' | 'CANDIDATE_NOT_PENDING' | 'GUEST_PHASE_CLOSED' | 'MATCH_FINISHED' | 'INVALID_REASON'>`.

Lock order: match, users (actor and proposer, sorted ascending), candidate,
then insert the entry.

1. Lock the match via the candidate. Lock the admin actor and the proposer in
   ascending id order, as `adminAddEntry` does, and confirm the actor is an
   admin.
2. Not an admin → `FORBIDDEN`; missing match/candidate → `NOT_FOUND`.
3. Match `played` or `cancelled` → `MATCH_FINISHED`.
4. `now < match.guestPhaseAt` → `GUEST_PHASE_CLOSED` (reuses the existing
   "guests only from Monday 14:00" message).
5. `candidate.status !== 'pending'` → `CANDIDATE_NOT_PENDING`.
6. Treat the match as locked when `match.status === 'locked'` or
   `now >= match.lockAt`.
   - Locked: require a valid reason (non-empty, at most 255 characters) →
     `INVALID_REASON`; the entry is `confirmed` regardless of capacity.
   - Not locked: ignore any reason; status is `confirmed` when
     `remainingSpots(tx, match) > 0`, otherwise `queued`.
7. Insert a normal guest entry: `kind: 'guest'`, `guestName`, `memberId: null`,
   `hostMemberId: candidate.proposerMemberId`, the computed status,
   `createdAt`/`updatedAt: now`.
8. Update the candidate: `approved`, `entryId`, `decidedBy: actorId`,
   `decidedAt: now`, `updatedAt: now`.
9. Audit `guest_candidate.approve` with
   `{ guestName, proposerMemberId, entryId, entryStatus, reason }`.

The transaction does not call `offerNext`: the entry is either confirmed
(a spot was free) or queued behind existing members. Later free spots follow
the normal queue path.

### `rejectGuestCandidate(db, { candidateId, actorId, now })`

Returns `Result<GuestCandidate, 'FORBIDDEN' | 'NOT_FOUND' | 'CANDIDATE_NOT_PENDING' | 'MATCH_FINISHED'>`.

1. Lock the match via the candidate; lock the admin actor.
2. `FORBIDDEN` / `NOT_FOUND` / `MATCH_FINISHED` as above.
3. `candidate.status !== 'pending'` → `CANDIDATE_NOT_PENDING`.
4. Set `rejected`, `decidedBy`, `decidedAt`, `updatedAt`.
5. Audit `guest_candidate.reject` with
   `{ guestName, proposerMemberId }`.

Rejection is allowed before `guestPhaseAt`, unlike approval.

### Reads

- `listMyGuestCandidates(db, { matchId, memberId })`: candidates where
  `proposerMemberId = memberId`, left-joined to `entries` for `entryStatus`,
  ordered by `createdAt`, then `id`.
- `listGuestCandidates(db, matchId)`: all candidates for the match, joined to
  `users` for `proposerName` and to `entries` for `entryStatus`, same order.

## Server actions: `src/app/actions/guestCandidates.ts`

All actions use `requireMember` / `requireAdmin`, validate positive integer ids,
verify the candidate belongs to the posted `matchId` before mutating, run
`advanceMatch` first for admin approvals/rejections, and return `ActionResult`.

- `proposeGuestCandidateAction`: reads `matchId` and `guestName`; on success
  `revalidatePath('/')`.
- `withdrawGuestCandidateAction`: reads `matchId` and `candidateId`; on success
  `revalidatePath('/')`.
- `approveGuestCandidateAction`: reads `matchId`, `candidateId` and `reason`;
  calls `approveGuestCandidate`, then best-effort
  `notifyGuestCandidateDecision`; revalidates `/`, `/admin`,
  `/admin/matches/{id}`.
- `rejectGuestCandidateAction`: same without a reason; calls
  `rejectGuestCandidate` and the notification.

Push failures are caught and logged, like `notifyLiveOffers` today.

## Member UI

Replace `GuestForm` with `src/components/GuestCandidates.tsx` (server
component) on the home page.

- Rendered when `now >= match.signupOpensAt` and the match is not `played` or
  `cancelled`.
- `canPropose = match.status === 'scheduled' && now < match.lockAt`.
- The form (`proposeCandidate` intent) is shown only while `canPropose`.
- The list shows only the member's own candidates, arrival order, with a status
  label:
  - Pending → **Withdraw** button (intent `withdrawCandidate`) while the match
    is not played/cancelled.
  - Approved → "On the roster" when `entryStatus === 'confirmed'`,
    "On the waiting list" when `entryStatus === 'queued'`, "Promoted"/other
    entry statuses as a generic approved state.
  - Rejected / Withdrawn → status only.
- Empty state when the member has no candidates.

`MatchActionForm` gains `proposeCandidate` (name input, like today's add-guest
field) and `withdrawCandidate`, with `candidateId` added to its props. Its
`addGuest` intent and the guest-name field are removed.

Removed as part of the direct path:

- `src/components/GuestForm.tsx`
- `addGuest` in `src/domain/entries.ts`
- `addGuestAction` in `src/app/actions/match.ts`
- `addGuest` entries in `MatchActionForm`
- Message keys used only by the old form may be removed once nothing
  references them.

`removeGuest` stays unchanged: the proposer, as host, can still remove an
approved guest until lock, and admins can remove one as today.

## Admin UI

New `src/components/AdminGuestCandidates.tsx` (client forms inside a server
shell), added to `src/app/admin/matches/[id]/page.tsx` near the roster. It only
decides on existing candidates; it has no proposal form.

- Visible when the match has candidates or from `signupOpensAt` onward.
- Rows in arrival order: guest name, proposer, proposal time, status badge.
- Pending rows:
  - **Approve** — disabled with a hint before `guestPhaseAt` ("Approvals open
    {guestPhaseAt}"). When `spotsLeft === 0` and pre-lock, show "Adds the guest
    to the waiting list". When locked, require a reason field.
  - **Reject** — available to admins as soon as the candidate exists.
- Decided rows are read-only with the status badge. Rejected/withdrawn rows
  stay visible to admins.
- Empty state when there are no candidates.

Time display uses the existing `TZ` and `Intl` formatting approach; add a
small shared helper in `src/lib/time.ts` only if no existing formatter fits.

## Notifications

New category `guest_candidate`, default on, added to the enum, `CATEGORY_DEFAULTS`
and `NOTIFICATION_CATEGORIES`. It appears automatically in the profile
notification settings; add the category label in all three locales.

New copy events in `src/lib/notificationCopy.ts`, all using `{{name}}` and
`{{date}}`:

- `guest_candidate_approved` — approved onto the roster.
- `guest_candidate_queued` — approved onto the waiting list.
- `guest_candidate_rejected` — rejected.

`notifyGuestCandidateDecision(db, { candidate, entryStatus, transport, now })`
in `src/domain/notifications.ts`:

- Recipient is `candidate.proposerMemberId`; the proposer's locale picks the
  copy.
- Outcome is `rejected` when `entryStatus` is absent, `queued` when the entry
  is queued, otherwise `approved`.
- `eventKey = guest_candidate:{candidate.id}:{approved|queued|rejected}` so a
  retried action cannot send twice.
- URL `/`.
- Disabled/inactive proposers and a disabled preference send nothing, through
  the existing `sendMemberNotification`.

The scheduled `guest_phase` push copy and its settings label change meaning:
proposals already opened on Friday, so the Monday push announces that
**admins can now approve guest candidates**. Update the copy in all three
locales and the base design's weekly cycle line.

## Audit

- `guest_candidate.approve` — actor, candidate id, guest name, proposer, entry
  id, entry status, reason (post-lock only).
- `guest_candidate.reject` — actor, candidate id, guest name, proposer.

Proposal and withdrawal are member self-service and are not audited, matching
normal sign-up actions.

## i18n

Add to `messages/{he,en,es}.json`:

- `match.candidates.*` (title, hint, name label/placeholder, propose, empty,
  withdraw, status labels, roster/waiting-list labels, locked hint).
- `admin.match.candidates.*` (title, empty, proposer, proposedAt, approve,
  reject, reason, approvalsOpen, waitlistHint, status labels).
- `notifications.categories.guest_candidate`.
- `errors.CANDIDATE_NOT_PENDING` (new code). `NOT_PENDING` already exists for
  account linking ("Only pending members can be linked") and must not be
  reused or overwritten.

Use logical spacing utilities only. Hebrew is RTL; names use `<bdi>` as in the
roster.

## Migration and test wiring

1. Edit `src/db/schema.ts`.
2. Run `npm run db:generate` (loads `.env`; uses
   `MIGRATE_DATABASE_URL ?? DATABASE_URL`).
3. Commit the generated `drizzle/*.sql` and `drizzle/meta/*`.
4. Add `guest_candidates` to the `tables` array in `tests/db.ts` (before
   `entries` and `matches` in truncation order is not required because of
   `CASCADE`, but keep the list coherent).

## Tests

`tests/domain/guestCandidates.test.ts` (new):

- Proposal is rejected before `signupOpensAt`, accepted at/after it, rejected
  at/after lock, and rejected for played/cancelled matches.
- Blank and over-long names fail; duplicate names are allowed.
- Candidates are listed in arrival order and only for their proposer.
- Withdraw works for the proposer while pending, fails for another member and
  for a decided candidate, and works after lock.
- Approval before `guestPhaseAt` fails with `GUEST_PHASE_CLOSED`.
- Approval with a free spot creates a confirmed guest entry with the proposer
  as host; with no spot creates a queued entry.
- Post-lock approval creates a confirmed entry over capacity and requires a
  reason.
- Approval and rejection are one-shot (`CANDIDATE_NOT_PENDING` on retry) and
  write audit rows.
- Concurrent approvals of the same candidate: one wins, the other gets
  `CANDIDATE_NOT_PENDING`, and only one guest entry exists.
- Concurrent admin mutations on different matches with reciprocal hosts do not
  deadlock (user rows locked in ascending id order).
- Rejection is allowed before `guestPhaseAt`.

`tests/domain/notifications.test.ts`:

- New category default and copy for the three outcomes.
- `eventKey` dedupe: a repeated decision notification sends once.
- Preference off / inactive proposer sends nothing.

Page tests:

- `tests/domain/homePage.test.tsx`: the candidate card renders from signup
  open, the form disappears after lock, and only own candidates appear.
- `tests/domain/adminMatchPage.test.tsx`: all candidates render; Approve is
  gated before `guestPhaseAt`; reject is available.

Unit:

- `tests/unit/guestCopy.test.ts` (or equivalent) covers the new member strings
  in all locales.

Update existing tests that reference `addGuest` / `GuestForm` and any
`tests/db.ts` expectations.

## Calls made in this document (partner may veto)

- Candidates are per match, not global.
- Proposal window is `signupOpensAt` through `lockAt`; withdrawal remains
  available after lock while pending.
- Rejection is allowed from proposal time; only approval waits for
  `guestPhaseAt`.
- Post-lock approval is an admin override over capacity and requires a reason,
  consistent with `adminAddEntry`.
- Candidate rows are never deleted by normal flows; decisions are statuses, so
  admins keep the full record. Deleting a whole match removes its candidates
  with the rest of the match data.
- The new push category is named `guest_candidate` and has three copy variants.
- The existing Monday `guest_phase` push is reworded to announce guest
  approvals.
- Admins have no on-behalf proposal form. An admin proposing their own guest
  may approve it themselves; that is an admin decision and is audited like any
  other approval.
- New error code is `CANDIDATE_NOT_PENDING`; the existing `NOT_PENDING`
  (account linking) is not touched.
- `deleteMatch` removes the match's candidates along with its other data.

## What is left to the builder

- Exact Hebrew, English and Spanish wording within the intent above.
- Component layout details within the existing card/badge/button patterns.
- The precise index set, if the query planner shows one is unnecessary at this
  scale.
- Whether to add a shared date-time formatter or format inline.
- Concrete test fixtures and seeds.

## Verification

- `npx tsc --noEmit`
- `npm run lint`
- `npm test` with Postgres running (`docker compose up -d db`) and
  `.env.test` present.
- Manual pass: propose before Monday, confirm the admin cannot approve yet,
  approve with a free spot, approve with a full roster and watch the queue
  offer, reject, withdraw, and approve after lock with a reason.
- Confirm a pending candidate never appears in roster, queue, charges or bill
  totals.
