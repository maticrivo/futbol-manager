# Homepage Manage-Match Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give admins a one-click shortcut from the homepage match card to that match's admin page, plus an admin link in the no-match empty state.

**Architecture:** Pass an optional `manageHref` to the existing `MatchCard` server component and render it as an outline button in the header badge row; compute the href from the signed-in member's role in `src/app/page.tsx`. In the homepage empty state, render a link to `/admin` for admins. Reuse existing translation keys, so no message-file or domain changes.

**Tech Stack:** Next.js App Router, React 19, TypeScript, next-intl, Vitest with `react-dom/static` prerender.

**Spec:** `docs/superpowers/specs/2026-12-07-homepage-manage-match-link-design.md`

## Global Constraints

- Tests require Postgres: run `docker compose up -d db` before any test command, including a single file.
- Verification commands are `npx tsc --noEmit`, `npm run lint`, and `npm test`.
- Reuse `admin.dashboard.manageMatch` and `nav.admin`; do not add or edit message keys in `messages/{he,en,es}.json`.
- Admin detection is `member.role === 'admin'`; the role comes from `requireMember()`.
- Use logical Tailwind utilities only (`ms-`/`me-`/`ps-`/`pe-`); `tests/unit/rtl.test.ts` rejects `ml-`/`mr-`/`pl-`/`pr-`.
- No database schema, domain, action, or admin-page changes.

## Review Focus

1. **Role gating:** a regular member never sees `/admin/matches/` or `/admin` links added by this change. (*Pinned to Tasks 1 and 2 in `tests/domain/homePage.test.tsx`*).
2. **Correct match target:** the link points at the exact upcoming match rendered on the page, not a different match id. (*Pinned to Task 1 in `tests/domain/homePage.test.tsx`*).
3. **Empty state:** with no upcoming match, an admin gets `/admin` and a regular member gets no admin link. (*Pinned to Task 2 in `tests/domain/homePage.test.tsx`*).
4. **Copy/locale parity:** no new keys are introduced; the label resolves through the existing `admin` and `nav` namespaces in all locales. (*Pinned to Task 1; full message parity is already covered by `tests/unit/copy.test.ts`*).
5. **No homepage regressions:** existing action-ordering, roster, candidate, and bag tests stay green after header markup changes. (*Pinned to Task 3 full-suite run*).

---

### Task 1: Manage link on the upcoming-match card

**Files:**
- Modify: `src/components/MatchCard.tsx`
- Modify: `src/app/page.tsx`
- Test: `tests/domain/homePage.test.tsx`

**Interfaces:**
- Consumes: `MatchCard` props `Pick<MatchView, 'match' | 'phase' | 'spotsLeft'> & { response?: ResponseChip | null }`; `member.role` from `requireMember()`; translation key `admin.dashboard.manageMatch`.
- Produces: `MatchCard` accepts an optional `manageHref?: string | null`. When non-null it renders `<Link href={manageHref}>` inside `<Button asChild variant="outline" size="sm">` in the header badge row. `src/app/page.tsx` passes `/admin/matches/${match.id}` for admins and `null` otherwise.

- [ ] **Step 1: Write the failing tests**

Append to `tests/domain/homePage.test.tsx`:

```ts
it('links an admin from the homepage match card to that match’s admin page', async () => {
  const { match, admin } = await scenario()
  const html = await render(admin)
  expect(html).toContain(`href="/admin/matches/${match.id}"`)
  expect(html).toContain('dashboard.manageMatch')
})

it('does not show the manage link to a regular member', async () => {
  const { match, viewer } = await scenario()
  const html = await render(viewer)
  expect(html).not.toContain(`href="/admin/matches/${match.id}"`)
  expect(html).not.toContain('dashboard.manageMatch')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/domain/homePage.test.tsx`
Expected: FAIL — the admin test cannot find `href="/admin/matches/{id}"`.

- [ ] **Step 3: Implement the prop and wiring**

In `src/components/MatchCard.tsx`:
- Import `Link` from `next/link` and `Button` from `@/components/ui/Button`.
- Add `manageHref = null` to the destructured props and the prop type: `{ response?: ResponseChip | null; manageHref?: string | null }`.
- Fetch the admin namespace alongside the existing translations:
  `const [locale, t, ta] = await Promise.all([getLocale(), getTranslations('match'), getTranslations('admin')])`.
- Inside the existing header `div.flex.flex-wrap.items-center.gap-2`, after the phase `Badge`, render:

```tsx
{manageHref && (
  <Button asChild variant="outline" size="sm">
    <Link href={manageHref}>{ta('dashboard.manageMatch')}</Link>
  </Button>
)}
```

In `src/app/page.tsx`, pass the computed href to the existing `<MatchCard>`:

```tsx
<MatchCard
  match={match}
  phase={phase}
  spotsLeft={spotsLeft}
  response={responseChip(view)}
  manageHref={member.role === 'admin' ? `/admin/matches/${match.id}` : null}
/>
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/domain/homePage.test.tsx`
Expected: PASS for both new tests and all pre-existing homepage tests.

- [ ] **Step 5: Commit**

```bash
git add src/components/MatchCard.tsx src/app/page.tsx tests/domain/homePage.test.tsx
git commit -m "feat: add manage-match shortcut to homepage match card for admins"
```

---

### Task 2: Admin link in the no-match empty state

**Files:**
- Modify: `src/app/page.tsx`
- Test: `tests/domain/homePage.test.tsx`

**Interfaces:**
- Consumes: `member.role`; translation key `nav.admin`; `Button` from `@/components/ui/Button` and `Link` from `next/link`.
- Produces: When `getUpcomingMatch` returns null and the member is an admin, the empty-state card renders `<Link href="/admin">`; otherwise it renders no `/admin` link.

- [ ] **Step 1: Write the failing tests**

Append to `tests/domain/homePage.test.tsx`:

```ts
it('links an admin to the admin dashboard when no match is scheduled', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const html = await render(admin)
  expect(html).toContain('href="/admin"')
  expect(html).toContain('nav.admin')
})

it('does not show the admin shortcut to a regular member when no match is scheduled', async () => {
  const viewer = (await createMember(testDb, { name: 'Viewer' })).member
  expect(await render(viewer)).not.toContain('href="/admin"')
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/domain/homePage.test.tsx`
Expected: FAIL — the admin empty-state test cannot find `href="/admin"`.

- [ ] **Step 3: Implement the empty-state link**

In `src/app/page.tsx`:
- Import `Link` from `next/link` and `Button` from `@/components/ui/Button`.
- Fetch the nav namespace next to the existing match translations:
  `const [t, tn] = await Promise.all([getTranslations('match'), getTranslations('nav')])`.
  (Replace the current single `getTranslations('match')` call; the early empty-state return stays where it is.)
- Inside the empty-state `<Card>`, after the `match.empty` paragraph, render:

```tsx
{member.role === 'admin' && (
  <Button asChild variant="outline" size="sm">
    <Link href="/admin">{tn('admin')}</Link>
  </Button>
)}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/domain/homePage.test.tsx`
Expected: PASS for all homepage tests.

- [ ] **Step 5: Commit**

```bash
git add src/app/page.tsx tests/domain/homePage.test.tsx
git commit -m "feat: link admins to the admin dashboard from the homepage empty state"
```

---

### Task 3: Full verification

**Files:**
- None (verification only)

**Interfaces:**
- Consumes: The full workspace after Tasks 1 and 2.
- Produces: Confirmation that types, lint, and the complete test suite pass.

- [ ] **Step 1: Ensure Postgres is running**

Run: `docker compose up -d db`

- [ ] **Step 2: Type-check**

Run: `npx tsc --noEmit`
Expected: no output, exit code 0.

- [ ] **Step 3: Lint**

Run: `npm run lint`
Expected: exit code 0 with no errors.

- [ ] **Step 4: Run the full test suite**

Run: `npm test`
Expected: all tests pass, including `tests/unit/rtl.test.ts`, `tests/unit/copy.test.ts`, and `tests/domain/homePage.test.tsx`.

- [ ] **Step 5: Report**

Report the three command results. No commit is needed if no files changed.
