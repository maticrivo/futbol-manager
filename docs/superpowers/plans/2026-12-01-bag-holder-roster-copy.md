# Bag Holder, Roster Icons and Roster Copy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mark the bag taker and backup in the rosters, add a copyable WhatsApp roster message, and show who currently has the bag on each match's page.

**Architecture:** A derived `getBagHolder` query walks back to the last real taker (`actual ?? assigned`), skipping cancelled weeks and weeks recorded as "no one". `getMatchView` exposes it to the member page; the admin match page reuses it. A pure `buildRosterMessage` in `src/lib/copy.ts` assembles the group message, and a `bagRoleOf` helper keeps the roster icon logic testable.

**Tech Stack:** Next.js App Router (server components), React 19, strict TypeScript, Drizzle/Postgres, next-intl, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-bag-holder-and-roster-copy-design.md`

## Global Constraints

- No database schema change and no migration.
- All user-facing copy in `messages/{he,en,es}.json`; Hebrew is RTL. The WhatsApp builder keeps its own hardcoded he/en/es strings, matching `buildGroupMessage`.
- Use logical Tailwind spacing (`ms-`/`me-`/`ps-`/`pe-`); `tests/unit/rtl.test.ts` fails on `ml-`/`mr-`/`pl-`/`pr-` inside `src/`.
- Dates and times come from `src/lib/time.ts` (`formatMatchDate`); never format match times ad hoc.
- Names in generated messages use nickname-if-set (`name.nickname?.trim() || name.name`), matching `MemberName`.
- Tests need Postgres first: `docker compose up -d db`. Run an individual file with `npx vitest run <path>`.
- Verify each task with `npx tsc --noEmit` and `npm run lint` in addition to its tests.

## Review Focus

- A week explicitly recorded as "no one" must not blank the holder; it falls back to the older real taker (Task 1).
- The first ever match has no holder: no empty label, no dangling copy line (Tasks 1, 3, 5).
- A draw with no backup: no backup icon, no backup line (Tasks 3, 4).
- Guests appear in the numbered roster but are never marked as taker/backup (Tasks 3, 4).
- Empty roster or empty venue: the copy still builds cleanly with no dangling `· ` or labels (Task 3).

---

### Task 1: `getBagHolder` domain helper

**Files:**
- Modify: `src/domain/bag.ts`
- Test: `tests/domain/bag.test.ts`

**Interfaces:**
- Produces: `export type BagHolder = { memberId: string; name: string | null; nickname: string | null }`
- Produces: `export async function getBagHolder(db: Db, input: { before: Date }): Promise<BagHolder | null>`
- Consumes: existing `bagDuties`, `matches`, `users` schema; `alias` from `drizzle-orm/pg-core`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/domain/bag.test.ts` (add `getBagHolder` to the existing import from `@/domain/bag`):

```ts
it('reports the recorded taker as the current bag holder', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-23', ana, beto)
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect(await getBagHolder(testDb, { before: next.kickoffAt }))
    .toEqual({ memberId: beto, name: 'Beto', nickname: null })
})

it('falls back to the assignee when the earlier week was never recorded', async () => {
  const [ana] = await makeMembers('Ana')
  await setDuty('2027-03-23', ana, null)
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect((await getBagHolder(testDb, { before: next.kickoffAt }))?.memberId).toBe(ana)
})

it('skips a week recorded as no one and keeps the older taker', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-16', beto, null)
  const none = await createMatchForDate(testDb, '2027-03-23')
  await testDb.insert(bagDuties).values({
    matchId: none.id, assignedMemberId: ana, assignedAt: none.kickoffAt,
    recordedBy: ana, recordedAt: none.kickoffAt,
  })
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect((await getBagHolder(testDb, { before: next.kickoffAt }))?.memberId).toBe(beto)
})

it('skips cancelled matches', async () => {
  const [ana, beto] = await makeMembers('Ana', 'Beto')
  await setDuty('2027-03-16', beto, null)
  await setDuty('2027-03-23', ana, null, true)
  const next = await createMatchForDate(testDb, '2027-03-30')
  expect((await getBagHolder(testDb, { before: next.kickoffAt }))?.memberId).toBe(beto)
})

it('ignores the viewing match and later matches', async () => {
  const [ana] = await makeMembers('Ana')
  const current = await createMatchForDate(testDb, '2027-03-30')
  await setDuty('2027-03-30', ana, null)
  await setDuty('2027-04-06', ana, null)
  expect(await getBagHolder(testDb, { before: current.kickoffAt })).toBeNull()
})

it('has no holder before the first duty', async () => {
  const first = await createMatchForDate(testDb, '2027-03-30')
  expect(await getBagHolder(testDb, { before: first.kickoffAt })).toBeNull()
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/bag.test.ts`
Expected: FAIL because `getBagHolder` is not exported.

- [ ] **Step 3: Implement `getBagHolder` in `src/domain/bag.ts`**

Add `desc` to the `drizzle-orm` import and `alias` from `drizzle-orm/pg-core`. Implement:

```ts
export type BagHolder = { memberId: string; name: string | null; nickname: string | null }

const holderActual = alias(users, 'bag_holder_actual')
const holderAssigned = alias(users, 'bag_holder_assigned')

/** The taker of the most recent earlier week; `before` is the viewing match's kickoff. */
export async function getBagHolder(
  db: Db,
  input: { before: Date },
): Promise<BagHolder | null> {
  const [row] = await db.select({
    actualMemberId: bagDuties.actualMemberId,
    actualName: holderActual.name,
    actualNickname: holderActual.nickname,
    assignedMemberId: bagDuties.assignedMemberId,
    assignedName: holderAssigned.name,
    assignedNickname: holderAssigned.nickname,
  }).from(bagDuties)
    .innerJoin(matches, eq(matches.id, bagDuties.matchId))
    .leftJoin(holderActual, eq(bagDuties.actualMemberId, holderActual.id))
    .leftJoin(holderAssigned, eq(bagDuties.assignedMemberId, holderAssigned.id))
    .where(and(
      lt(matches.kickoffAt, input.before),
      ne(matches.status, 'cancelled'),
      // An explicit "no one" record (recorded but empty) leaves the bag where it was.
      or(isNotNull(bagDuties.actualMemberId), isNull(bagDuties.recordedAt)),
    ))
    .orderBy(desc(matches.kickoffAt))
    .limit(1)

  if (!row) return null
  return row.actualMemberId
    ? { memberId: row.actualMemberId, name: row.actualName, nickname: row.actualNickname }
    : { memberId: row.assignedMemberId, name: row.assignedName, nickname: row.assignedNickname }
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/bag.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/domain/bag.ts tests/domain/bag.test.ts
git commit -m "feat: derive the current bag holder from the last taker"
```

---

### Task 2: Expose `bagHolder` on the match view

**Files:**
- Modify: `src/domain/matchView.ts`
- Test: `tests/domain/matchView.test.ts`

**Interfaces:**
- Consumes: `getBagHolder(db, { before })` from Task 1.
- Produces: `MatchView.bagHolder: BagPerson | null` where `BagPerson = { memberId: string; name: string | null; nickname: string | null }` (already defined here).

- [ ] **Step 1: Write the failing tests**

Add to `tests/domain/matchView.test.ts`:

```ts
it('exposes the previous week’s taker as the current bag holder', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: ana.id, assignedAt: previous.kickoffAt,
  })

  const view = await getMatchView(testDb, { matchId: match.id, memberId: ana.id, now: match.signupOpensAt })
  expect(view.bagHolder).toEqual({ memberId: ana.id, name: 'Ana', nickname: null })
})

it('has no bag holder for the first match', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  const view = await getMatchView(testDb, { matchId: match.id, memberId: member.id, now: match.signupOpensAt })
  expect(view.bagHolder).toBeNull()
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/matchView.test.ts`
Expected: FAIL because `bagHolder` is undefined.

- [ ] **Step 3: Wire `getBagHolder` into `getMatchView`**

Import `getBagHolder` from `./bag`, add `bagHolder: BagPerson | null` to `MatchView`, and in the return object:

```ts
bagHolder: await getBagHolder(db, { before: match.kickoffAt }),
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/matchView.test.ts`
Expected: PASS (all existing cases too).

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/domain/matchView.ts tests/domain/matchView.test.ts
git commit -m "feat: expose the current bag holder on the match view"
```

---

### Task 3: Roster WhatsApp message builder

**Files:**
- Modify: `src/lib/copy.ts`
- Test: `tests/unit/copy.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type RosterPlayer = { name: string; guest?: boolean }
  export type RosterCopyInput = {
    date: string
    venue: string
    players: readonly RosterPlayer[]
    taker?: string | null
    backup?: string | null
    holder?: string | null
    url: string
  }
  export function buildRosterMessage(locale: string, input: RosterCopyInput): string
  ```

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/copy.test.ts` (import `buildRosterMessage`):

```ts
const roster = {
  date: 'Tue 30 Mar, 20:30',
  venue: 'Campo',
  players: [{ name: 'Ana' }, { name: 'Noa', guest: true }],
  taker: 'Ana',
  backup: 'Beto',
  holder: 'Caro',
  url: 'https://example.test',
}

it('builds a numbered roster with the bag lines', () => {
  const msg = buildRosterMessage('en', roster)
  expect(msg).toContain('Roster for Tue 30 Mar, 20:30 · Campo')
  expect(msg).toContain('1. Ana')
  expect(msg).toContain('2. Noa (guest)')
  expect(msg).toContain('Takes the bag: Ana')
  expect(msg).toContain('Backup: Beto')
  expect(msg).toContain('Currently has the bag: Caro')
  expect(msg.endsWith('\nhttps://example.test')).toBe(true)
})

it('omits bag lines that have no value', () => {
  const msg = buildRosterMessage('en', { ...roster, taker: null, backup: null, holder: null })
  expect(msg).not.toContain('Takes the bag')
  expect(msg).not.toContain('Backup')
  expect(msg).not.toContain('Currently has the bag')
  expect(msg).toContain('1. Ana')
})

it('drops the separator when the venue is empty', () => {
  const msg = buildRosterMessage('en', { ...roster, venue: '' })
  expect(msg).toContain('Roster for Tue 30 Mar, 20:30\n')
})

it('still ends with the URL when the roster is empty', () => {
  const msg = buildRosterMessage('en', { ...roster, players: [], taker: null, backup: null, holder: null })
  expect(msg.split('\n').at(-1)).toBe('https://example.test')
})

it('localizes the roster copy', () => {
  expect(buildRosterMessage('he', roster)).toContain('לוקח את התיק: Ana')
  expect(buildRosterMessage('es', roster)).toContain('Se lleva el bolso: Ana')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/copy.test.ts`
Expected: FAIL because `buildRosterMessage` is not exported.

- [ ] **Step 3: Implement `buildRosterMessage` in `src/lib/copy.ts`**

Add a `rosterCopy` table keyed by locale with `heading`, `guest`, `taker`, `backup`, `holder` strings:

- en: `Roster for {{where}}` / `guest` / `Takes the bag` / `Backup` / `Currently has the bag`
- he: `הסגל למשחק ב־{{where}}` / `אורח` / `לוקח את התיק` / `גיבוי` / `כרגע עם התיק`
- es: `Lista para el partido del {{where}}` / `invitado` / `Se lleva el bolso` / `Suplente` / `Actualmente tiene el bolso`

`where = [input.date, input.venue].filter(Boolean).join(' · ')`. Build lines in order: `⚽ <heading>`, then `` `${i + 1}. ${name}${guest ? ` (${guestLabel})` : ''}` ``, then `🎒 taker`, `🛟 backup`, `📦 holder` only when the value is non-null/non-empty, then the URL. Join with `\n`. Fall back to `en` for unknown locales, like `buildGroupMessage`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/copy.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/lib/copy.ts tests/unit/copy.test.ts
git commit -m "feat: build the WhatsApp roster message"
```

---

### Task 4: Bag icons in both rosters

**Files:**
- Modify: `src/components/ui/icons.tsx`
- Modify: `src/lib/bag-duty.ts`
- Modify: `src/components/RosterList.tsx`
- Modify: `src/components/AdminRoster.tsx`
- Modify: `src/app/page.tsx`
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `messages/{he,en,es}.json`
- Test: `tests/unit/bag-duty.test.ts`

**Interfaces:**
- Produces: `export function bagRoleOf(memberId: string | null, takerMemberId: string | null, backupMemberId: string | null): 'taker' | 'backup' | null`
- Produces: `IconName` gains `'backpack'`.
- Consumes: `MatchView.bagDuty` from Task 2; `BagDutyView` shape `{ assigned, backup, actual }`.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/bag-duty.test.ts` (import `bagRoleOf`):

```ts
it('marks the taker and the backup by member id', () => {
  expect(bagRoleOf('ana', 'ana', 'beto')).toBe('taker')
  expect(bagRoleOf('beto', 'ana', 'beto')).toBe('backup')
  expect(bagRoleOf('caro', 'ana', 'beto')).toBeNull()
  expect(bagRoleOf(null, 'ana', 'beto')).toBeNull()
  expect(bagRoleOf('ana', 'ana', null)).toBe('taker')
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/unit/bag-duty.test.ts`
Expected: FAIL because `bagRoleOf` is not exported.

- [ ] **Step 3: Implement the helper, icon and markup**

In `src/lib/bag-duty.ts`:

```ts
export function bagRoleOf(
  memberId: string | null,
  takerMemberId: string | null,
  backupMemberId: string | null,
): 'taker' | 'backup' | null {
  if (memberId === null) return null
  if (memberId === takerMemberId) return 'taker'
  if (memberId === backupMemberId) return 'backup'
  return null
}
```

In `src/components/ui/icons.tsx`, add `'backpack'` to `IconName` and a case:

```tsx
case 'backpack':
  return (
    <svg {...commonProps}>
      <path d="M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8z" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
      <path d="M8 13h8" />
      <path d="M8 20v-4h8v4" />
    </svg>
  )
```

Add to `match.bag` in all three message files:

- en: `"takerIcon": "Takes the bag"`, `"backupIcon": "Backup"`
- he: `"takerIcon": "לוקח את התיק"`, `"backupIcon": "גיבוי"`
- es: `"takerIcon": "Se lleva el bolso"`, `"backupIcon": "Suplente"`

In `RosterList.tsx`, add props `takerMemberId: string | null` and `backupMemberId: string | null`, import `bagRoleOf` and `Icon` (already imported), and after the name/badges block render:

```tsx
{role && (
  <Icon
    name="backpack"
    size={16}
    role="img"
    aria-label={t(role === 'taker' ? 'bag.takerIcon' : 'bag.backupIcon')}
    title={t(role === 'taker' ? 'bag.takerIcon' : 'bag.backupIcon')}
    className={`ms-2 inline-block align-middle ${role === 'taker' ? 'text-primary' : 'text-muted'}`}
  />
)}
```

with `const role = entry.kind === 'member' ? bagRoleOf(entry.memberId, takerMemberId, backupMemberId) : null` inside the map.

In `AdminRoster.tsx`, add `memberId: string | null` to `RosterRow`, add the same two props, import `bagRoleOf` and `Icon`, and render the same icon after the name using `t('match.bag.takerIcon')` / `t('match.bag.backupIcon')`.

In `src/app/page.tsx`, derive:

```ts
const bagTakerId = view.bagDuty ? (view.bagDuty.actual ?? view.bagDuty.assigned).memberId : null
const bagBackupId = view.bagDuty?.backup?.memberId ?? null
```

and pass `takerMemberId={bagTakerId} backupMemberId={bagBackupId}` to `RosterList`.

In `src/app/admin/matches/[id]/page.tsx`, add `memberId: entry.memberId` to `rosterRows`, derive the same two ids from `bagDuty`, and pass them to `AdminRoster`.

- [ ] **Step 4: Run the test and checks**

Run: `npx vitest run tests/unit/bag-duty.test.ts tests/unit/rtl.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/components/ui/icons.tsx src/lib/bag-duty.ts src/components/RosterList.tsx \
  src/components/AdminRoster.tsx src/app/page.tsx "src/app/admin/matches/[id]/page.tsx" \
  messages/he.json messages/en.json messages/es.json tests/unit/bag-duty.test.ts
git commit -m "feat: mark the bag taker and backup in the rosters"
```

---

### Task 5: Show who currently has the bag

**Files:**
- Modify: `src/components/BagDutyPanel.tsx`
- Modify: `src/components/BagDutyForm.tsx`
- Modify: `src/app/page.tsx`
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `messages/{he,en,es}.json`
- Test: `tests/domain/homePage.test.tsx`, `tests/domain/adminMatchPage.test.tsx`

**Interfaces:**
- Consumes: `MatchView.bagHolder` from Task 2, `BagPerson` from `src/domain/matchView`.
- Produces: `BagDutyPanel({ duty: BagDutyView | null, holder: BagPerson | null })`.
- Produces: `BagDutyForm` gains `holder: BagPerson | null` prop.

- [ ] **Step 1: Write the failing tests**

In `tests/domain/homePage.test.tsx` (add `bagDuties` to the schema import):

```ts
it('shows who currently has the bag from the previous match, even before the draw', async () => {
  const { viewer } = await scenario()
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: holder.id, assignedAt: previous.kickoffAt,
  })
  expect(await render(viewer)).toContain('bag.holder')
})
```

In `tests/domain/adminMatchPage.test.tsx`, remove `'BagDutyForm'` from the mocked-forms loop and add (next to the `EditMatchForm` mock):

```ts
let bagFormProps: Record<string, unknown> | null = null
vi.doMock('@/components/BagDutyForm', () => ({
  default: (props: Record<string, unknown>) => {
    bagFormProps = props
    return null
  },
}))
```

Reset `bagFormProps = null` in `beforeEach`, then add (import `bagDuties` too):

```ts
it('passes the previous taker as the current holder to the bag card', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const { member: holder } = await createMember(testDb, { name: 'Holder' })
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: holder.id, assignedAt: previous.kickoffAt,
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))
  expect(bagFormProps?.holder).toEqual({ memberId: holder.id, name: 'Holder', nickname: null })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/homePage.test.tsx tests/domain/adminMatchPage.test.tsx`
Expected: FAIL — the holder line key is absent and `holder` prop is undefined.

- [ ] **Step 3: Implement the holder line**

Add to `match.bag` (member copy) in all three messages:

- en: `"holder": "Currently has the bag: <name></name>"`
- he: `"holder": "כרגע עם התיק: <name></name>"`
- es: `"holder": "Actualmente tiene el bolso: <name></name>"`

Add to `admin.match.bag` in all three messages:

- en: `"holder": "Currently has the bag:"`
- he: `"holder": "כרגע עם התיק:"`
- es: `"holder": "Actualmente tiene el bolso:"`

`BagDutyPanel`: accept `duty: BagDutyView | null` and `holder: BagPerson | null`. Render the holder line first when present:

```tsx
{holder && (
  <p className="text-sm text-ink">{t.rich('bag.holder', { name: nameTag(holder) })}</p>
)}
```

Keep the existing duty lines inside `{duty && (<>…</>)}`.

`src/app/page.tsx`: change the condition to `{(view.bagDuty || view.bagHolder) && <BagDutyPanel duty={view.bagDuty} holder={view.bagHolder} />}`.

`BagDutyForm`: add `holder: BagPerson | null` and render under the title:

```tsx
{holder && (
  <p className="text-sm text-ink">
    {t('admin.match.bag.holder')}{' '}
    <MemberName name={holder.name} nickname={holder.nickname} />
  </p>
)}
```

`src/app/admin/matches/[id]/page.tsx`: pass `holder={view.bagHolder}` to `BagDutyForm` and extend the render condition to `{((canRecordBag || canDraw) || view.bagHolder) && (…)}`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/homePage.test.tsx tests/domain/adminMatchPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Typecheck, lint, commit**

```bash
npx tsc --noEmit && npm run lint
git add src/components/BagDutyPanel.tsx src/components/BagDutyForm.tsx src/app/page.tsx \
  "src/app/admin/matches/[id]/page.tsx" messages/he.json messages/en.json messages/es.json \
  tests/domain/homePage.test.tsx tests/domain/adminMatchPage.test.tsx
git commit -m "feat: show who currently has the bag on the match page"
```

---

### Task 6: Roster copy card on the admin match page

**Files:**
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `messages/{he,en,es}.json`
- Test: `tests/domain/adminMatchPage.test.tsx`

**Interfaces:**
- Consumes: `buildRosterMessage(locale, input)` from Task 3; `view.bagDuty`, `view.bagHolder` from Tasks 2 and 5; exiting `CopyMessage` and `requestOrigin`.

- [ ] **Step 1: Write the failing test**

Append to `tests/domain/adminMatchPage.test.tsx` (import `entries` and `bagDuties` from the schema; `createMember` already imported):

```ts
it('offers a copyable roster message with the bag lines', async () => {
  const previous = await createMatchForDate(testDb, '2027-03-23')
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const ana = (await createMember(testDb, { name: 'Ana' })).member
  const beto = (await createMember(testDb, { name: 'Beto' })).member
  const caro = (await createMember(testDb, { name: 'Caro' })).member
  await testDb.insert(entries).values([
    { matchId: match.id, memberId: ana.id, kind: 'member', status: 'confirmed' },
    { matchId: match.id, memberId: beto.id, kind: 'member', status: 'confirmed' },
  ])
  await testDb.insert(bagDuties).values({
    matchId: previous.id, assignedMemberId: caro.id, actualMemberId: caro.id, assignedAt: previous.kickoffAt,
  })
  await testDb.insert(bagDuties).values({
    matchId: match.id, assignedMemberId: ana.id, backupMemberId: beto.id, assignedAt: match.lockAt,
  })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const html = await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  expect(html).toContain('Roster for')
  expect(html).toContain('1. Ana')
  expect(html).toContain('2. Beto')
  expect(html).toContain('Takes the bag: Ana')
  expect(html).toContain('Backup: Beto')
  expect(html).toContain('Currently has the bag: Caro')
  expect(html).toContain('https://admin.example/')
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/adminMatchPage.test.tsx`
Expected: FAIL because the roster copy card is not rendered.

- [ ] **Step 3: Build and render the card**

In `src/app/admin/matches/[id]/page.tsx`, import `buildRosterMessage`, then after the existing `signupCopy`:

```ts
const bagTaker = bagDuty ? (bagDuty.actual ?? bagDuty.assigned) : null
const display = (person: { name: string | null; nickname: string | null }) =>
  person.nickname?.trim() || person.name || ''
const rosterCopy = buildRosterMessage(locale, {
  date: formatMatchDate(current.kickoffAt, locale),
  venue: current.venue,
  players: roster.map(entry => ({
    name: entry.kind === 'guest' ? (entry.guestName ?? '') : (entry.memberNickname?.trim() || entry.memberName || ''),
    guest: entry.kind === 'guest',
  })),
  taker: bagTaker ? display(bagTaker) : null,
  backup: bagDuty?.backup ? display(bagDuty.backup) : null,
  holder: view.bagHolder ? display(view.bagHolder) : null,
  url: `${origin}/`,
})
```

After the signup-copy `Card`, render when `current.status !== 'cancelled'`:

```tsx
<Card variant="default" padding="lg" className="space-y-4">
  <h2 className="text-xl font-semibold text-ink">{t('match.copy.rosterTitle')}</h2>
  <pre dir="auto" className="whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-surface-muted border border-line p-4 text-sm text-ink font-mono">{rosterCopy}</pre>
  <CopyMessage text={rosterCopy} label={t('match.copy.rosterButton')} />
</Card>
```

Add to `admin.match.copy` in all three messages:

- en: `"rosterTitle": "Roster message"`, `"rosterButton": "Copy roster message"`
- he: `"rosterTitle": "הודעת סגל"`, `"rosterButton": "העתקת הודעת הסגל"`
- es: `"rosterTitle": "Mensaje de la lista"`, `"rosterButton": "Copiar mensaje de la lista"`

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/domain/adminMatchPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Full verification and commit**

```bash
npx tsc --noEmit && npm run lint && npm test
git add "src/app/admin/matches/[id]/page.tsx" messages/he.json messages/en.json messages/es.json \
  tests/domain/adminMatchPage.test.tsx
git commit -m "feat: add the roster WhatsApp copy to the admin match page"
```
