# Convert Guest Entries to Member History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin pick one active member, tick that person's past/upcoming confirmed guest entries, and convert them into member entries with charges and transferred payments.

**Architecture:** One transaction in `src/domain/billing.ts` locks matches/users/entries in the established order, converts entries, creates member charges for locked/played matches, refunds active guest payments into member payments, and audits. A server action in `src/app/actions/admin.ts` and a new admin route per member expose it.

**Tech Stack:** Next.js App Router server components/actions, React 19 `useActionState`, Drizzle ORM/Postgres, next-intl (`he`/`en`/`es`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-convert-guest-entry-to-member-design.md`

## Global Constraints

- No schema or migration changes.
- Lock order: matches ascending id, then users ascending id, then entries ascending id. Validate every input before any write so a returned error leaves nothing changed.
- Money is integer agorot; billing month is `billingMonthOf(match.kickoffAt)`.
- Domain returns `Result<T, CODE>`; expected failures use error codes present in all three message files.
- New user-visible copy in `messages/{he,en,es}.json`; Hebrew is RTL. Use logical Tailwind utilities only (no `ml-`/`mr-`/`pl-`/`pr-`).
- Tests need Postgres (`docker compose up -d db`) and `.env.test`.
- Verify with `npx tsc --noEmit`, `npm run lint`, `npm test`.

## Review Focus

- Two selected guest entries on the same match for the same member must fail atomically with `MEMBER_ALREADY_IN_MATCH`, not hit the `(match_id, member_id)` unique constraint.
- A guest payment that was already refunded must not be refunded a second time or transferred; only unrefunded `payment` rows move.
- Transferred payment amount larger than the match charge must leave the remainder as member credit, not vanish or over-allocate a month.
- Conversion on a scheduled match must not create a charge yet; conversion on a played/locked match must create one charge even when several entries are converted.
- A failed multi-entry conversion (one invalid entry) must leave every entry, charge, payment and audit row untouched.

---

### Task 1: Domain conversion and candidate listing

**Files:**
- Modify: `src/domain/billing.ts`
- Create: `tests/domain/convertGuestEntries.test.ts`

**Interfaces:**
- Consumes existing `entries`, `matches`, `users`, `guestPayments`, `payments`, `charges`, `paymentAllocations` tables; `lockMatch` from `./entries`; `chargeAddedMember` from `./charges`; `insertGuestRefund` in the same module; `allocateAvailableCredit` from `./allocations`; `writeAudit`.
- Produces:
  - `convertGuestEntriesToMember(db, { actorId, memberId, entryIds, now })` returning `Result<{ entries: Entry[]; chargesCreated: number; transferredGuestPayments: number }, ConvertGuestEntriesError>` where `type ConvertGuestEntriesError = 'FORBIDDEN' | 'NOT_FOUND' | 'MEMBER_NOT_FOUND' | 'TARGET_NOT_ACTIVE' | 'NOT_GUEST' | 'NOT_CONFIRMED' | 'MATCH_CANCELLED' | 'MEMBER_ALREADY_IN_MATCH' | 'NO_ENTRIES'`.
  - `listConvertibleGuestEntries(db, memberId)` returning `ConvertibleGuestEntry[]` with `{ entryId, matchId, matchDate, kickoffAt, guestName, hostName, hasActivePayment }`.

- [ ] **Step 1: Write failing domain tests**

Create `tests/domain/convertGuestEntries.test.ts`. Use fixtures: admin, active target member, another active member, `createMatchForDate(testDb, '2027-03-30')` (and a second date), `insertGuest` from `../db`; set `matches.status` to `'locked'` / `'played'` / `'cancelled'` directly. Cover:

```ts
it('converts selected guest entries to an active member and audits each entry', ...)
it('creates one charge for a played or locked match and none for a scheduled match', ...)
it('transfers an active guest payment as refund plus member payment in the match month', ...)
it('leaves an already refunded guest payment untouched', ...)
it('leaves any leftover transferred amount as member credit', ...)
it('rejects invalid conversions atomically without writes', ...)
```

Assertions to pin:
- Converted `entries` row has `kind: 'member'`, `memberId: target.id`, `guestName: null`, `hostMemberId: null`, same `status` and `attended`.
- Played/locked conversion creates one `charges` row with `amountAgorot: match.costAgorot`, `billingMonth: billingMonthOf(match.kickoffAt)`, `status: 'charged'`; scheduled conversion creates zero charges. Converting two entries on different locked matches creates two charges.
- Active guest payment of 3500 becomes one `guest_payments` refund row (`kind: 'refund'`, `amountAgorot: -3500`, `refundOfId: payment.id`) and one `payments` row (`memberId`, `amountAgorot: 3500`, `method: 'other'`, `recordedBy: adminId`) with a `payment_allocations` row for the match's billing month; `memberBalance` and `memberBill` show the charge covered as paid.
- Payment of 5000 against a 3500 charge leaves 1500 unallocated credit.
- Already-refunded payment is unchanged; no second refund/member payment.
- Rejections: empty ids `NO_ENTRIES`; non-admin `FORBIDDEN`; missing/inactive target `MEMBER_NOT_FOUND`/`TARGET_NOT_ACTIVE`; missing entry `NOT_FOUND`; member entry `NOT_GUEST`; non-confirmed entry `NOT_CONFIRMED`; cancelled match `MATCH_CANCELLED`; target already has any entry row on that match or two selected entries share a match `MEMBER_ALREADY_IN_MATCH`.
- When two entries are submitted and the second is a member entry, the first guest entry, charges, payments and audits remain unchanged.
- Audit rows exist for `entry.convert_to_member` (one per entry, detail has guest name, host id, match id), `guest_payment.refund` and `payment.record`.
- `listConvertibleGuestEntries` excludes cancelled matches, non-confirmed entries and matches where the member already has any entry; returns confirmed guest entries sorted by guest name, host name, match date; sets `hasActivePayment: true` only for unrefunded guest payments.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/domain/convertGuestEntries.test.ts`
Expected: FAIL — export not found.

- [ ] **Step 3: Implement in `src/domain/billing.ts`**

Add imports for `asc`, `inArray` (if not present), `chargeAddedMember`, `allocateAvailableCredit`, and `type Entry`. Implement `convertGuestEntriesToMember(db, ...)` in one transaction:

1. Deduplicate `entryIds`; empty → `err('NO_ENTRIES')`.
2. Read the entries' `matchId`s without locking, lock distinct matches ascending with `for('update')`.
3. Lock `[actorId, memberId]` unique sorted users `for('update')`; check actor role admin (`FORBIDDEN`), target exists (`MEMBER_NOT_FOUND`) and `status === 'active'` (`TARGET_NOT_ACTIVE`).
4. Lock the entries sorted ascending `for('update')` and validate every one before writing: exists `NOT_FOUND`, `kind === 'guest'` `NOT_GUEST`, `status === 'confirmed'` `NOT_CONFIRMED`, match status !== `'cancelled'` `MATCH_CANCELLED`, no existing member row on that match for `memberId` and no duplicate selected match `MEMBER_ALREADY_IN_MATCH`.
5. For each entry, update `kind: 'member'`, `memberId`, `guestName: null`, `hostMemberId: null`, `updatedAt: now` returning the updated row; write `entry.convert_to_member` audit with `{ guestName, hostMemberId, matchId }`.
6. For each distinct locked/played match call `chargeAddedMember(tx, match, memberId, now)` once and count it in `chargesCreated`.
7. For each converted entry, read its `guestPayments`; for each `kind === 'payment'` with no refund row whose `refundOfId` equals that payment id:
   - call `insertGuestRefund(tx, original, { actorId, now, note: 'Converted to member' })`;
   - insert `payments` row `{ memberId, amountAgorot: original.amountAgorot, paidAt: original.paidAt, method: 'other', note: 'Converted guest payment #' + original.id (+ original note if present, truncated to 255), recordedBy: actorId, createdAt: now }`;
   - compute that month's outstanding charged debt minus allocations, insert a `payment_allocations` row for `Math.min(original.amountAgorot, outstanding)` if positive, then call `allocateAvailableCredit(tx, memberId, now)` for any remainder;
   - write `payment.record` audit; increment `transferredGuestPayments`.
8. Return the updated entries, charge count and transferred count.

Implement `listConvertibleGuestEntries` with joins to `matches` and host `users`, filter confirmed guest / non-cancelled / member has no entry row on that match, detect active guest payments, and sort guest name, host name, match date ascending.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/domain/convertGuestEntries.test.ts tests/domain/billing.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/billing.ts tests/domain/convertGuestEntries.test.ts docs/superpowers/specs/2026-12-17-convert-guest-entry-to-member-design.md
git commit -m "convert guest entries to member billing history"
```

---

### Task 2: Server action and error copy

**Files:**
- Modify: `src/app/actions/admin.ts`
- Modify: `messages/en.json`, `messages/he.json`, `messages/es.json`
- Modify: `tests/domain/adminActions.test.ts`

**Interfaces:**
- Consumes `convertGuestEntriesToMember` from Task 1, `parseUserId`, `toActionResult`, `requireAdmin`, `getDb`.
- Produces `convertGuestEntriesAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult>` reading `memberId` and repeated `entryId` values.

- [ ] **Step 1: Add failing action tests and error copy**

In `tests/domain/adminActions.test.ts` add import of `convertGuestEntriesAction` and tests:
- converts selected entries for the signed-in admin and revalidates `/admin/members`, `/admin`, `/admin/money`, `/bill`, `/admin/members/${memberId}/guest-entries` and each affected `/admin/matches/${matchId}`;
- returns `{ ok: false, code: 'NO_ENTRIES' }` when no `entryId` is posted and `{ ok: false, code: 'MEMBER_NOT_FOUND' }` for a bad member id, without revalidating;
- returns the domain error code unchanged (e.g. `MEMBER_ALREADY_IN_MATCH`) without revalidating.

Add to `errors` in all three message files:
- `NO_ENTRIES`: en `"Select at least one guest entry."`; he `"יש לבחור לפחות רשומת אורח אחת."`; es `"Elegí al menos una entrada de invitado."`
- `MEMBER_ALREADY_IN_MATCH`: en `"This member already has an entry for that match."`; he `"לחבר הזה כבר יש רשומה במשחק הזה."`; es `"Este miembro ya tiene una inscripción en ese partido."`

Run: `npx vitest run tests/domain/adminActions.test.ts`
Expected: FAIL — action missing.

- [ ] **Step 2: Implement the action**

In `src/app/actions/admin.ts`, import `convertGuestEntriesToMember`, then implement `convertGuestEntriesAction`:

- `requireAdmin()`;
- parse `memberId` with `parseUserId`; if null return `NOT_FOUND`;
- parse all `entryId` values with `positiveId`; if none return `NO_ENTRIES`, if any invalid return `NOT_FOUND`;
- call `convertGuestEntriesToMember(db, { actorId: admin.id, memberId, entryIds, now: new Date() })`; on failure return `toActionResult(result)`;
- revalidate `/admin/members`, `/admin`, `/admin/money`, `/bill`, `/admin/members/${memberId}/guest-entries`, and each distinct `/admin/matches/${matchId}` from the returned entries;
- return `{ ok: true }`.

- [ ] **Step 3: Run tests to verify they pass**

Run: `npx vitest run tests/domain/adminActions.test.ts tests/domain/convertGuestEntries.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/app/actions/admin.ts messages/en.json messages/he.json messages/es.json tests/domain/adminActions.test.ts
git commit -m "add admin action to convert guest entries"
```

---

### Task 3: Admin conversion page and member card link

**Files:**
- Create: `src/components/ConvertGuestEntriesForm.tsx`
- Create: `src/app/admin/members/[memberId]/guest-entries/page.tsx`
- Modify: `src/app/admin/members/page.tsx`
- Modify: `messages/en.json`, `messages/he.json`, `messages/es.json`
- Create: `tests/domain/convertGuestEntriesPage.test.tsx`

**Interfaces:**
- Consumes `convertGuestEntriesAction` from Task 2, `listConvertibleGuestEntries` and `ConvertibleGuestEntry` from Task 1, `listMembers`/`Member`, `requireAdmin`, `formatMatchDate`.
- Produces client component `ConvertGuestEntriesForm({ memberId, rows }: { memberId: string; rows: { entryId: number; guestName: string; hostName: string | null; matchDate: string; hasActivePayment: boolean }[] })`.

- [ ] **Step 1: Add failing page/component tests**

Create `tests/domain/convertGuestEntriesPage.test.tsx` in the style of `adminMatchPage.test.tsx` (mock `next-intl/server`, `@/lib/auth`, `@/db`, `next/navigation`; mock `ConvertGuestEntriesForm` to capture `memberId`/`rows`; render with `prerender`). Seed an active member, another active member, matches and guest entries plus a member entry for one match. Assert:
- page passes only convertible entries for the member (excluded: other members' occupied match, cancelled match, non-confirmed, non-guest), with `hasActivePayment`, formatted date and names;
- page renders the admin link/back and no entry rows state `admin.members.guestEntries.empty` when none;
- `ConvertGuestEntriesForm` static render contains checkbox inputs named `entryId`, hidden `memberId`, submit label `admin.members.guestEntries.convert`, and only logical spacing utilities;
- `AdminMembers` page includes `href="/admin/members/{id}/guest-entries"` for active members and not for disabled members.

Run: `npx vitest run tests/domain/convertGuestEntriesPage.test.tsx`
Expected: FAIL — modules missing.

- [ ] **Step 2: Implement component and page**

`ConvertGuestEntriesForm.tsx` (`'use client'`): use `useActionState(convertGuestEntriesAction, null)`; render a `<form>` with hidden `memberId`; a list of rows each with `<input type="checkbox" name="entryId" value={row.entryId}>`, guest name in `<bdi>`, host name in `<bdi>` or dash, match date, and a paid badge when `hasActivePayment`; a `SubmitButton` with keys `convert`/`converting`; an error div showing `errors.<code>` via `t.has` like other admin components. Use `Card`, `Badge`, `Button`/`SubmitButton` patterns and logical spacing classes only.

`page.tsx`: validate the `[memberId]` param as a non-empty id up to 64 chars (otherwise `notFound()`), `requireAdmin()`, `getDb()`, load `listConvertibleGuestEntries(db, memberId)`, the target member from `listMembers` (or return `notFound()` if missing), locale and translations, and render heading `admin.members.guestEntries.title`, member line using `forMember` + `<bdi>`, hint and the form or empty message. Show linked back button to `/admin/members` using existing `admin.members.guestEntries.back`.

Add UI copy under `admin.members.guestEntries` in all three locales with these keys: `link`, `back`, `title`, `forMember`, `empty`, `guest`, `host`, `match`, `paid`, `convert`, `converting`, `hint`. Use:
- en: link `Guest entries`, back `Back to members`, title `Convert guest entries`, forMember `For {name}`, empty `No guest entries to convert.`, guest `Guest`, host `Host`, match `Match`, paid `Paid as guest`, convert `Convert to member`, converting `Converting…`, hint `Selected guest entries become this member's entries. Played or locked matches are added to their monthly bill; guest payments become paid credit.`
- he: link `רשומות אורח`, back `חזרה לחברים`, title `המרת רשומות אורח`, forMember `עבור {name}`, empty `אין רשומות אורח להמרה.`, guest `אורח`, host `מארח`, match `משחק`, paid `שולם כאורח`, convert `המרה לחבר`, converting `ממיר…`, hint `רשומות האורח שנבחרו יהפכו לרשומות של החבר. משחקים שנעלו או שוחקו יתווספו לחשבון החודשי, ותשלומי אורח יהפכו לזיכוי.`
- es: link `Entradas de invitados`, back `Volver a miembros`, title `Convertir entradas de invitados`, forMember `Para {name}`, empty `No hay entradas de invitados para convertir.`, guest `Invitado`, host `Anfitrión`, match `Partido`, paid `Pagado como invitado`, convert `Convertir a miembro`, converting `Convirtiendo…`, hint `Las entradas seleccionadas pasan a ser del miembro. Los partidos jugados o bloqueados se agregan a su factura mensual y los pagos de invitado quedan como saldo pagado.`

`AdminMembers` page: for `member.status === 'active'`, add a link/button to `/admin/members/${member.id}/guest-entries` labelled `t('members.guestEntries.link')`.

- [ ] **Step 3: Run tests and checks**

Run: `npx vitest run tests/domain/convertGuestEntriesPage.test.tsx tests/domain/adminRoster.test.tsx tests/unit/rtl.test.ts tests/unit/guestCopy.test.ts`
Expected: PASS.

- [ ] **Step 4: Run full verification**

Run: `npx tsc --noEmit`, `npm run lint`, `npm test`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/ConvertGuestEntriesForm.tsx src/app/admin/members/\[memberId\]/guest-entries/page.tsx src/app/admin/members/page.tsx messages/en.json messages/he.json messages/es.json tests/domain/convertGuestEntriesPage.test.tsx
git commit -m "add guest-to-member conversion page"
```
