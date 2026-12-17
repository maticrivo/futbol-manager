# Member Disable Reason Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin enter an optional free-text reason when disabling a member, and show that reason to admins on the member card.

**Architecture:** Add nullable `user.disabled_reason` via Drizzle migration; `setMemberStatus` validates/stores it and audits it; `setMemberStatusAction` reads the optional form field; `MemberActions` opens a confirmation modal with Cancel/Disable and the members page renders the reason for disabled members.

**Tech Stack:** Next.js App Router server actions, React 19 `useActionState`, Drizzle/Postgres, next-intl (`he`/`en`/`es`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-member-disable-reason-design.md`

## Global Constraints

- Money is untouched; no date math.
- DB change: edit `src/db/schema.ts`, run `npm run db:generate`, commit `drizzle/*.sql` and `drizzle/meta/*`.
- Reuse `errors.INVALID_REASON`; no new error code.
- Copy in `messages/{he,en,es}.json`; `he` is RTL, logical Tailwind utilities only (`ms-`/`me-`/`ps-`/`pe-`).
- Tests need Postgres: `docker compose up -d db`; verify with `npx tsc --noEmit`, `npm run lint`, `npm test`.

## Review Focus

- A whitespace-only reason must save as `null`, not an empty string, and disabling must still succeed.
- A reason over 255 characters (counted by code point, matching `isValidReason`) must fail with `INVALID_REASON` and leave the member active/pending unchanged.
- Re-enabling or approving a member must clear `disabledReason`.
- A failed disable (e.g. `INVALID_REASON`) must keep the modal open and show the error; canceling without submitting must not disable.
- Self-disable must remain unavailable and rejected with `FORBIDDEN`.

---

### Task 1: Schema, domain, and domain tests

**Files:**
- Modify: `src/db/schema.ts`
- Generate: `drizzle/*.sql`, `drizzle/meta/*`
- Modify: `src/domain/members.ts`
- Modify: `tests/domain/members.test.ts`

**Interfaces:**
- Consumes: existing `setMemberStatus`, `writeAudit`, `isValidReason` from `./charges` (or inline `[...trimmed].length <= 255`).
- Produces:
  - `user.disabledReason: string | null` in schema (`varchar('disabled_reason', { length: 255 })`).
  - `setMemberStatus(db, actorId, memberId, status, reason?: string): Promise<Result<Member, 'FORBIDDEN' | 'NOT_FOUND' | 'INVALID_REASON'>>`.

- [ ] **Step 1: Add schema column and migration**

In `src/db/schema.ts` `users`, add `disabledReason: varchar('disabled_reason', { length: 255 })` after `nickname`. Run `npm run db:generate`.

- [ ] **Step 2: Write failing domain tests**

In `tests/domain/members.test.ts` add tests:
- Disable with `'  Violated rules  '` stores `disabledReason: 'Violated rules'` in returned member and `detail` of `member.status` audit includes `{ status: 'disabled', reason: 'Violated rules' }`.
- Disable with `'   '` stores `disabledReason: null` and succeeds.
- Disable with `'x'.repeat(256)` returns `{ ok: false, code: 'INVALID_REASON' }` and member stays active.
- Re-enable after a reasoned disable returns `disabledReason: null`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `npx vitest run tests/domain/members.test.ts`
Expected: FAIL (column/signature missing).

- [ ] **Step 4: Implement domain change**

In `src/domain/members.ts`:
- Change signature to accept optional `reason?: string`, error union adds `'INVALID_REASON'`.
- After target checks (and before update): compute `const trimmedReason = reason?.trim() ?? ''`; if `status === 'disabled'` and `trimmedReason` is non-empty and `[...trimmedReason].length > 255` return `err('INVALID_REASON')`. `const disabledReason = status === 'disabled' && trimmedReason.length > 0 ? trimmedReason : null`.
- Update with `{ status, disabledReason }`.
- Audit detail: `status === 'disabled' ? { status, reason: disabledReason } : { status }`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run tests/domain/members.test.ts tests/domain/adminMembers.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/db/schema.ts drizzle src/domain/members.ts tests/domain/members.test.ts
git commit -m "add optional disabled reason to member status"
```

---

### Task 2: Action, action tests, translations, UI

**Files:**
- Modify: `src/app/actions/admin.ts`
- Modify: `tests/domain/adminActions.test.ts`
- Modify: `src/components/MemberActions.tsx`
- Modify: `src/app/admin/members/page.tsx`
- Modify: `messages/en.json`, `messages/he.json`, `messages/es.json`

**Interfaces:**
- Consumes: `setMemberStatus(db, actorId, memberId, status, reason?)` from Task 1; existing `useActionState` status form in `MemberActions`.
- Produces: `setMemberStatusAction` reads optional form field `reason`; `MemberActions` opens modal on Disable; members page renders `admin.members.disabledReason`.

- [ ] **Step 1: Write failing action tests**

In `tests/domain/adminActions.test.ts`, extend `statusForm` with optional `reason?: string` (set only when defined). Add test: disabling with reason `'  no-show  '` returns `{ ok: true }` and stored member has `disabledReason: 'no-show'`; disabling with `'x'.repeat(256)` returns `{ ok: false, code: 'INVALID_REASON' }`; re-enable clears to `null`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/domain/adminActions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement action and UI**

- `src/app/actions/admin.ts`: read `const rawReason = formData.get('reason'); const reason = typeof rawReason === 'string' ? rawReason : undefined`; pass to `setMemberStatus`.
- `messages/{en,he,es}.json` under `admin.members`: add
  - `disableReasonTitle`: "Disable member" / "השבתת חבר" / "Desactivar miembro"
  - `disableReasonLabel`: "Reason (optional)" / "סיבה (אופציונלי)" / "Motivo (opcional)"
  - `disableReasonPlaceholder`: "Why is this member being disabled?" / "מדוע החבר מושבת?" / "¿Por qué se desactiva a este miembro?"
  - `disabledReason`: "Reason" / "סיבה" / "Motivo"
  - `cancel`: "Cancel" / "ביטול" / "Cancelar" (check `common.cancel` exists and reuse `common.cancel` instead if present)
- `src/components/MemberActions.tsx`: add `useState` for modal open and `reason` field; the Disable button becomes `type="button"` opening a dialog (same overlay classes/role/aria-modal as `ReasonPrompt`) containing a form with hidden `memberId`, hidden `status=disabled`, textarea `name="reason"` (rows 3, maxLength 255, autoFocus, label via `Field`), `Cancel` button closing the modal, and submit `Disable` button. Show `ActionError` / `INVALID_REASON` inline inside modal. Render modal only while status is `active` or `pending` so successful revalidation closes it. For pending, keep Approve form as is and route Disable through the same modal.
- `src/app/admin/members/page.tsx`: when `member.status === 'disabled' && member.disabledReason`, render a line under the badges: `<bdi>{t('members.disabledReason')}: {member.disabledReason}</bdi>` styled like existing muted metadata.

- [ ] **Step 4: Run tests and checks**

Run: `npx vitest run tests/domain/adminActions.test.ts tests/domain/members.test.ts && npx tsc --noEmit && npm run lint`
Expected: PASS / no errors.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/admin.ts src/components/MemberActions.tsx src/app/admin/members/page.tsx messages tests/domain/adminActions.test.ts
git commit -m "add disable reason modal and display on member cards"
```
