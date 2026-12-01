# Configurable Bag Draw Schedule and Manual Draw — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins choose when the weekly bag draw runs — one global rule plus a per-match override — and trigger a one-shot draw on demand from the admin match page.

**Architecture:** The draw time stays a pure function of the match and settings, clamped to the roster lock. `ensureBagDuty` gains a `force` flag so the manual path reuses the exact same eligibility and credit logic. A global minutes setting lives in the key/value `settings` table; a nullable `matches.bag_draw_at` overrides it.

**Tech Stack:** Next.js 16 App Router, React 19, strict TS, Drizzle + Postgres 17, next-intl, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-bag-draw-schedule-design.md`

## Global Constraints

- Every new error code goes into `errors.*` in **all three** of `messages/he.json`, `messages/en.json`, `messages/es.json`. `he` is RTL.
- Logical Tailwind utilities only (`ms-`/`me-`/`ps-`/`pe-`, `start`/`end`); `tests/unit/rtl.test.ts` fails on `ml-`/`mr-`/`pl-`/`pr-` inside `src/`.
- Schema changes: edit `src/db/schema.ts` → `npm run db:generate` → commit both `drizzle/*.sql` and `drizzle/meta/*`. Test setup installs only committed migrations.
- Tests need Postgres first: `docker compose up -d db`, and `.env.test` with `TEST_DATABASE_URL`. The setup drops schemas, so never point it at a real database.
- Domain functions take `db` (or a transaction), receive `now: Date`, and return `Result<T, CODE>` via `ok`/`err`.
- Verify with `npx tsc --noEmit`, `npm run lint`, and `npm test` (or `npx vitest run <path>` for one file).

## Review Focus

1. **Kickoff moved earlier than an existing override** — `bagDrawAt` sits after the new kickoff; `updateMatch` must reject the change instead of leaving a draw time past kickoff. (Test: Task 2.)
2. **Global minutes longer than the lock-to-kickoff gap** — e.g. 1440 minutes on a 20:00 kickoff would land before the 14:00 lock; the draw must wait for the lock. (Test: Task 3.)
3. **Boundary instants** — 1 ms before `drawAt` (no draw) and exactly `drawAt` (draws); exactly kickoff (no draw, no fabrication). (Test: Task 3.)
4. **Two admins pressing "Draw now" at once** — exactly one row and one success; the loser gets `ALREADY_DRAWN`. (Test: Task 4.)
5. **Manual early draw followed by the scheduled tick** — the roster must not receive a second `bag_duty` push. (Test: Task 5.)

---

### Task 1: Global bag draw setting

**Files:**
- Modify: `src/domain/settings.ts` (type, defaults, validation, `getSettings`)
- Modify: `src/app/actions/admin.ts` (`updateSettingsAction`)
- Modify: `src/components/SettingsForm.tsx`
- Modify: `src/app/admin/settings/page.tsx`
- Modify: `messages/he.json`, `messages/en.json`, `messages/es.json`
- Test: `tests/domain/settings.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `Settings.bagDrawMinutesBeforeKickoff: number`, `DEFAULT_SETTINGS.bagDrawMinutesBeforeKickoff = 60`.

- [ ] **Step 1: Write the failing tests**

In `tests/domain/settings.test.ts`, add the key to the existing default-settings assertion (it uses `toEqual`, so it fails until the default exists):

```ts
it('provides default settings for Tuesday Football', () => {
  expect(DEFAULT_SETTINGS).toEqual({
    capacity: 14,
    costAgorot: 3500,
    venue: 'Onim (אונים)',
    venueUrl: 'https://maps.app.goo.gl/WPPALMNQFfW3MX7L6',
    kickoffTime: '20:00',
    queueWindowMinutes: 15,
    payboxUrl: '',
    bagDrawMinutesBeforeKickoff: 60,
  })
})

it('stores the bag draw window and rejects values outside 5–1440 minutes', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member

  expect(await updateSettings(testDb, admin.id, { bagDrawMinutesBeforeKickoff: 120 })).toMatchObject({ ok: true })
  expect((await getSettings(testDb)).bagDrawMinutesBeforeKickoff).toBe(120)

  for (const bad of [4, 1441, 60.5]) {
    expect(await updateSettings(testDb, admin.id, { bagDrawMinutesBeforeKickoff: bad }))
      .toEqual({ ok: false, code: 'INVALID_SETTING' })
  }
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/domain/settings.test.ts`
Expected: FAIL — `DEFAULT_SETTINGS` missing the key / `INVALID_SETTING` never returned for the new field.

- [ ] **Step 3: Implement the setting in `src/domain/settings.ts`**

Add `bagDrawMinutesBeforeKickoff: number` to `Settings`, `bagDrawMinutesBeforeKickoff: 60` to `DEFAULT_SETTINGS`, the key to `VALID_SETTING_KEYS`, and a read in `getSettings`:

```ts
bagDrawMinutesBeforeKickoff: parseNumericSetting(map.get('bagDrawMinutesBeforeKickoff'), DEFAULT_SETTINGS.bagDrawMinutesBeforeKickoff),
```

Validation in `updateSettings`, mirroring `queueWindowMinutes`:

```ts
if (patch.bagDrawMinutesBeforeKickoff !== undefined) {
  if (
    typeof patch.bagDrawMinutesBeforeKickoff !== 'number' ||
    !Number.isInteger(patch.bagDrawMinutesBeforeKickoff) ||
    patch.bagDrawMinutesBeforeKickoff < 5 ||
    patch.bagDrawMinutesBeforeKickoff > 1440
  ) {
    return err('INVALID_SETTING')
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/domain/settings.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire the action, form, page and copy**

`src/app/actions/admin.ts` → `updateSettingsAction`, after the `queueWindowMinutes` block:

```ts
const bagDrawValue = formData.get('bagDrawMinutesBeforeKickoff')
const bagDrawMinutesBeforeKickoff = typeof bagDrawValue === 'string' ? Number(bagDrawValue) : NaN
if (!Number.isInteger(bagDrawMinutesBeforeKickoff)) {
  return { ok: false, code: 'INVALID_SETTING' }
}
patch.bagDrawMinutesBeforeKickoff = bagDrawMinutesBeforeKickoff
```

`src/components/SettingsForm.tsx`: add prop `bagDrawMinutesBeforeKickoff: number` and render a `number` input (`min={5} max={1440} required`) named `bagDrawMinutesBeforeKickoff` right after the queue window field, using `Field` with `label={t('admin.settings.bagDrawMinutesBeforeKickoff')}` and `hint={t('admin.settings.bagDrawMinutesBeforeKickoffHint')}`. Same input class as the queue window field.

`src/app/admin/settings/page.tsx`: pass `bagDrawMinutesBeforeKickoff={settings.bagDrawMinutesBeforeKickoff}`.

Copy, in `messages/en.json` under `admin.settings`:

```json
"bagDrawMinutesBeforeKickoff": "Bag draw (minutes before kickoff)",
"bagDrawMinutesBeforeKickoffHint": "The draw runs this many minutes before kickoff, but never before the roster locks.",
```

`messages/he.json`:

```json
"bagDrawMinutesBeforeKickoff": "הגרלת התיק (דקות לפני השריקה)",
"bagDrawMinutesBeforeKickoffHint": "ההגרלה מתבצעת לפני השריקה, אך לא לפני נעילת הרשימה.",
```

`messages/es.json`:

```json
"bagDrawMinutesBeforeKickoff": "Sorteo del bolso (minutos antes del inicio)",
"bagDrawMinutesBeforeKickoffHint": "El sorteo se hace antes del inicio, pero nunca antes de cerrar la lista.",
```

- [ ] **Step 6: Verify and commit**

Run: `npx tsc --noEmit && npm run lint && npx vitest run tests/domain/settings.test.ts`
Expected: no type errors, no lint errors, PASS.

```bash
git add src/domain/settings.ts src/app/actions/admin.ts src/components/SettingsForm.tsx src/app/admin/settings/page.tsx messages tests/domain/settings.test.ts
git commit -m "feat: configurable bag draw window in settings"
```

---

### Task 2: Per-match draw override and the draw-time helper

**Files:**
- Modify: `src/db/schema.ts` (add `bag_draw_at`)
- Create: `drizzle/*.sql` and `drizzle/meta/*` via `npm run db:generate`
- Modify: `src/domain/matches.ts` (`UpdateMatchPatch`, `PATCH_KEYS`, validation, updates)
- Modify: `src/domain/bag.ts` (export `resolveBagDrawAt`)
- Modify: `src/app/actions/admin.ts` (`updateMatchAction`)
- Modify: `src/components/EditMatchForm.tsx`
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `messages/{he,en,es}.json`
- Test: `tests/unit/bag-draw-time.test.ts` (create), `tests/domain/matchEdits.test.ts`, `tests/domain/adminMatchActions.test.ts`

**Interfaces:**
- Consumes: `Settings.bagDrawMinutesBeforeKickoff` from Task 1.
- Produces: `resolveBagDrawAt(match: { bagDrawAt: Date | null; kickoffAt: Date; lockAt: Date }, settings: { bagDrawMinutesBeforeKickoff: number }): Date`; `UpdateMatchPatch.bagDrawAt?: Date | null`.

- [ ] **Step 1: Add the failing unit test for the helper**

Create `tests/unit/bag-draw-time.test.ts`:

```ts
import { expect, it } from 'vitest'
import { resolveBagDrawAt } from '@/domain/bag'

const kickoffAt = new Date('2027-03-30T17:00:00Z')
const lockAt = new Date('2027-03-30T11:00:00Z')

it('counts back from kickoff when the match has no override', () => {
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: null }, { bagDrawMinutesBeforeKickoff: 90 })
  expect(at.toISOString()).toBe('2027-03-30T15:30:00.000Z')
})

it('lets a per-match override win over the global rule', () => {
  const override = new Date('2027-03-29T09:00:00Z')
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: override }, { bagDrawMinutesBeforeKickoff: 90 })
  expect(at.toISOString()).toBe(override.toISOString())
})

it('never runs before the roster locks', () => {
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: null }, { bagDrawMinutesBeforeKickoff: 1440 })
  expect(at.toISOString()).toBe(lockAt.toISOString())
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/unit/bag-draw-time.test.ts`
Expected: FAIL — `resolveBagDrawAt` is not exported from `@/domain/bag`.

- [ ] **Step 3: Implement `resolveBagDrawAt` in `src/domain/bag.ts`**

```ts
/** The moment the draw becomes eligible: the override or the global rule, never before the roster locks. */
export function resolveBagDrawAt(
  match: { bagDrawAt: Date | null; kickoffAt: Date; lockAt: Date },
  settings: { bagDrawMinutesBeforeKickoff: number },
): Date {
  const candidate = match.bagDrawAt
    ?? new Date(match.kickoffAt.getTime() - settings.bagDrawMinutesBeforeKickoff * 60_000)
  return new Date(Math.max(candidate.getTime(), match.lockAt.getTime()))
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run tests/unit/bag-draw-time.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Add the column and generate the migration**

In `src/db/schema.ts`, inside `matches` after `lockAt`:

```ts
bagDrawAt: timestamp('bag_draw_at', { withTimezone: true, precision: 3, mode: 'date' }),
```

Run: `npm run db:generate`
Expected: a new `drizzle/NNNN_*.sql` with `ALTER TABLE "matches" ADD COLUMN "bag_draw_at" timestamp(3) with time zone;` plus updated `drizzle/meta/_journal.json` and snapshot. Commit them with this task — the test suite replays only committed migrations.

- [ ] **Step 6: Write the failing domain and action tests**

`tests/domain/matchEdits.test.ts`:

```ts
it('stores and clears the bag draw override, rejecting times at or after kickoff', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const now = new Date('2027-03-27T10:00:00Z')
  const base = { actorId: admin.id, matchId: match.id, now }
  const override = new Date('2027-03-29T09:00:00Z')

  expect(await updateMatch(testDb, { ...base, patch: { bagDrawAt: override } }))
    .toMatchObject({ ok: true, value: { bagDrawAt: override } })
  expect(await updateMatch(testDb, { ...base, patch: { bagDrawAt: match.kickoffAt } }))
    .toEqual({ ok: false, code: 'INVALID_PATCH' })
  expect(await updateMatch(testDb, { ...base, patch: { bagDrawAt: new Date('nope') } }))
    .toEqual({ ok: false, code: 'INVALID_PATCH' })
  expect(await updateMatch(testDb, { ...base, patch: { bagDrawAt: null } }))
    .toMatchObject({ ok: true, value: { bagDrawAt: null } })
})

it('rejects moving kickoff earlier than an existing bag draw override', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const now = new Date('2027-03-27T10:00:00Z')
  const bagDrawAt = match.kickoffAt
  await testDb.update(matches).set({ bagDrawAt }).where(eq(matches.id, match.id))

  expect(await updateMatch(testDb, {
    actorId: admin.id, matchId: match.id, now,
    patch: { kickoffAt: new Date(bagDrawAt.getTime() - 60_000) },
  })).toEqual({ ok: false, code: 'INVALID_PATCH' })
})
```

(`matches` is already imported by that test file.)

`tests/domain/adminMatchActions.test.ts`:

```ts
it('updateMatchAction stores and clears the bag draw override', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  form.set('bagDrawAt', '2027-03-29T12:00')
  expect(await updateMatchAction(null, form)).toEqual({ ok: true })
  expect((await getMatch(testDb, match.id))?.bagDrawAt?.toISOString()).toBe('2027-03-29T09:00:00.000Z')

  const clear = new FormData()
  clear.set('matchId', String(match.id))
  clear.set('bagDrawAt', '')
  expect(await updateMatchAction(null, clear)).toEqual({ ok: true })
  expect((await getMatch(testDb, match.id))?.bagDrawAt).toBeNull()
})
```

(`2027-03-29 12:00` Asia/Jerusalem is IDT, UTC+3, so `09:00Z`.)

- [ ] **Step 7: Run to verify they fail**

Run: `npx vitest run tests/domain/matchEdits.test.ts tests/domain/adminMatchActions.test.ts`
Expected: FAIL — `bagDrawAt` is not a valid patch key / the action ignores the field.

- [ ] **Step 8: Implement the patch and action**

`src/domain/matches.ts`:

```ts
export type UpdateMatchPatch = {
  // …existing keys
  bagDrawAt?: Date | null
}
```

Add `'bagDrawAt'` to `PATCH_KEYS`. Do **not** add it to `MONEY_KEYS` — the override stays editable after the roster locks, because the draw itself happens after lock.

Validation, next to the other date checks:

```ts
if (patch.bagDrawAt !== undefined && patch.bagDrawAt !== null) {
  if (!(patch.bagDrawAt instanceof Date) || Number.isNaN(patch.bagDrawAt.getTime())) return err('INVALID_PATCH')
}

const kickoffForDraw = patch.kickoffAt ?? match.kickoffAt
const drawOverride = patch.bagDrawAt !== undefined ? patch.bagDrawAt : match.bagDrawAt
if (drawOverride !== null && drawOverride.getTime() >= kickoffForDraw.getTime()) return err('INVALID_PATCH')
```

Then:

```ts
if (patch.bagDrawAt !== undefined) updates.bagDrawAt = patch.bagDrawAt
```

`src/app/actions/admin.ts` → `updateMatchAction`, after the date fields loop:

```ts
if (formData.has('bagDrawAt')) {
  const raw = stringField(formData, 'bagDrawAt').trim()
  if (raw === '') {
    patch.bagDrawAt = null
  } else {
    const parsed = DateTime.fromISO(raw, { zone: TZ })
    if (!parsed.isValid) return { ok: false, code: 'INVALID_PATCH' }
    patch.bagDrawAt = parsed.toJSDate()
  }
}
```

- [ ] **Step 9: Run to verify they pass**

Run: `npx vitest run tests/domain/matchEdits.test.ts tests/domain/adminMatchActions.test.ts tests/unit/bag-draw-time.test.ts`
Expected: PASS.

- [ ] **Step 10: Add the form field, page hint and copy**

`src/components/EditMatchForm.tsx`: add props `bagDrawAt: string` and `bagDrawHint: string`. Render a `datetime-local` input named `bagDrawAt` with `defaultValue={bagDrawAt}`, `disabled={finished}` (not `moneyDisabled`), right after the `lockAt` field:

```tsx
<Field label={t('admin.match.edit.bagDrawAt')} hint={t('admin.match.edit.bagDrawAtHint', { time: bagDrawHint })}>
  <input
    name="bagDrawAt" type="datetime-local" defaultValue={bagDrawAt} disabled={finished}
    className="h-11 w-full rounded-[var(--radius-md)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
  />
</Field>
```

`src/app/admin/matches/[id]/page.tsx`: load settings alongside the other fetches (`import { getMatch, getSettings } from '@/domain/matches'`), import `resolveBagDrawAt` from `@/domain/bag`, then pass:

```tsx
bagDrawAt={current.bagDrawAt ? localDateTime(current.bagDrawAt) : ''}
bagDrawHint={formatMatchDate(resolveBagDrawAt(current, settings), locale)}
```

Copy in `messages/en.json` under `admin.match.edit`:

```json
"bagDrawAt": "Bag draw (override)",
"bagDrawAtHint": "Leave empty to use the global rule — currently {time} for this match. Never runs before the roster locks.",
```

`messages/he.json`:

```json
"bagDrawAt": "הגרלת התיק (עקיפה)",
"bagDrawAtHint": "ריק = לפי ההגדרה הכללית — במשחק הזה: {time}. ההגרלה לא תתבצע לפני נעילת הרשימה.",
```

`messages/es.json`:

```json
"bagDrawAt": "Sorteo del bolso (excepción)",
"bagDrawAtHint": "Vacío = la regla general, para este partido: {time}. Nunca se sortea antes de cerrar la lista.",
```

- [ ] **Step 11: Verify and commit**

Run: `npx tsc --noEmit && npm run lint && npm run check:i18n`
Expected: clean.

```bash
git add src/db/schema.ts drizzle src/domain/matches.ts src/domain/bag.ts src/app/actions/admin.ts src/components/EditMatchForm.tsx 'src/app/admin/matches/[id]/page.tsx' messages tests
git commit -m "feat: per-match bag draw override"
```

---

### Task 3: Draw at the configured time

**Files:**
- Modify: `src/domain/bag.ts` (`ensureBagDuty`)
- Test: `tests/domain/bag.test.ts`

**Interfaces:**
- Consumes: `resolveBagDrawAt` (Task 2), `Settings` (Task 1).
- Produces: `ensureBagDuty(db, { matchId, now, random?, force? })` — `force: true` skips only the "too early" guard; `now >= kickoffAt` still draws nothing.

- [ ] **Step 1: Write the failing tests**

In `tests/domain/bag.test.ts` (add `settings` to the schema import):

```ts
it('moves the draw window with the global setting', async () => {
  await testDb.insert(settings).values({ key: 'bagDrawMinutesBeforeKickoff', value: '180' })
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)

  expect((await ensureBagDuty(testDb, { matchId, now: new Date(kickoff.getTime() - 180 * 60_000 - 1) })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: new Date(kickoff.getTime() - 180 * 60_000) })).created).toBe(true)
})

it('lets a per-match override settle the draw three hours before kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const [match] = await testDb.select().from(matches).where(eq(matches.id, matchId))
  const override = new Date(match.kickoffAt.getTime() - 3 * 60 * 60_000)
  await testDb.update(matches).set({ bagDrawAt: override }).where(eq(matches.id, matchId))

  expect((await ensureBagDuty(testDb, { matchId, now: new Date(override.getTime() - 1) })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: override, random: () => 0 })).created).toBe(true)
})

it('waits for the roster lock even when the setting points earlier', async () => {
  await testDb.insert(settings).values({ key: 'bagDrawMinutesBeforeKickoff', value: '1440' })
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const [match] = await testDb.select().from(matches).where(eq(matches.id, matchId))

  expect((await ensureBagDuty(testDb, { matchId, now: new Date(match.lockAt.getTime() - 1) })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: match.lockAt })).created).toBe(true)
})

it('forces a draw outside the window but never at or after kickoff', async () => {
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)
  const fourDaysBefore = new Date(kickoff.getTime() - 4 * 24 * 60 * 60_000)

  expect((await ensureBagDuty(testDb, { matchId, now: fourDaysBefore })).duty).toBeNull()
  expect((await ensureBagDuty(testDb, { matchId, now: fourDaysBefore, force: true })).created).toBe(true)

  const other = await signedUpMatch('2027-04-06', ['Beto'])
  const otherKickoff = await kickoffOf(other.matchId)
  expect((await ensureBagDuty(testDb, { matchId: other.matchId, now: otherKickoff, force: true })).duty).toBeNull()
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/domain/bag.test.ts`
Expected: FAIL — the window is still hardcoded at 60 minutes and `force` is not accepted.

- [ ] **Step 3: Implement in `src/domain/bag.ts`**

Import `getSettings` from `./settings`. Replace the hardcoded window:

```ts
const settings = await getSettings(db)
const drawAt = resolveBagDrawAt(match, settings)
if (!force && now.getTime() < drawAt.getTime()) return { duty: null, created: false }
if (now.getTime() >= match.kickoffAt.getTime()) return { duty: null, created: false }
```

Extend the input type:

```ts
export async function ensureBagDuty(
  db: Db,
  input: { matchId: number; now: Date; random?: () => number; force?: boolean },
): Promise<BagDrawResult>
```

`yield` (await) the settings read before the eligibility query, after the existing-row and match reads — a match that already has a row must still short-circuit without reading settings.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/domain/bag.test.ts tests/domain/tick.test.ts`
Expected: PASS, including the untouched default-60-minutes tick tests.

- [ ] **Step 5: Verify and commit**

Run: `npx tsc --noEmit && npm run lint`
Expected: clean.

```bash
git add src/domain/bag.ts tests/domain/bag.test.ts
git commit -m "feat: draw the bag at the configured time"
```

---

### Task 4: Manual draw domain function

**Files:**
- Modify: `src/domain/bag.ts` (`drawBagNow`)
- Test: `tests/domain/bag.test.ts`

**Interfaces:**
- Consumes: `ensureBagDuty` internals (Task 3).
- Produces:

```ts
export async function drawBagNow(
  db: Db,
  input: { actorId: string; matchId: number; now: Date; random?: () => number },
): Promise<Result<BagDuty, 'FORBIDDEN' | 'NOT_FOUND' | 'MATCH_FINISHED' | 'TOO_LATE' | 'ALREADY_DRAWN' | 'NO_ELIGIBLE_MEMBERS'>>
```

- [ ] **Step 1: Write the failing tests**

In `tests/domain/bag.test.ts` (add `auditLog` to the schema import, and import `drawBagNow`):

```ts
it('draws on demand before the window, once, with an audit entry', async () => {
  const [admin] = await makeMembers('Boss')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const kickoff = await kickoffOf(matchId)
  const early = new Date(kickoff.getTime() - 4 * 24 * 60 * 60_000)

  const drawn = await drawBagNow(testDb, { actorId: admin, matchId, now: early, random: () => 0 })
  expect(drawn.ok).toBe(true)
  expect(drawn.ok && drawn.value.assignedAt.toISOString()).toBe(early.toISOString())

  expect(await drawBagNow(testDb, { actorId: admin, matchId, now: early }))
    .toEqual({ ok: false, code: 'ALREADY_DRAWN' })
  expect(await testDb.select().from(bagDuties)).toHaveLength(1)

  const [audit] = await testDb.select().from(auditLog).where(eq(auditLog.action, 'bag.draw'))
  expect(audit.entityId).toBe(String(drawn.ok && drawn.value.id))
})

it('refuses non-admins, missing matches, finished matches, kickoff and empty rosters', async () => {
  const [admin, ana] = await makeMembers('Boss', 'Ana')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana'])
  const kickoff = await kickoffOf(matchId)
  const early = new Date(kickoff.getTime() - 60 * 60_000)

  expect(await drawBagNow(testDb, { actorId: ana, matchId, now: early })).toEqual({ ok: false, code: 'FORBIDDEN' })
  expect(await drawBagNow(testDb, { actorId: admin, matchId: 999999, now: early })).toEqual({ ok: false, code: 'NOT_FOUND' })
  expect(await drawBagNow(testDb, { actorId: admin, matchId, now: kickoff })).toEqual({ ok: false, code: 'TOO_LATE' })

  const empty = await createMatchForDate(testDb, '2027-04-06')
  expect(await drawBagNow(testDb, { actorId: admin, matchId: empty.id, now: new Date('2027-04-05T10:00:00Z') }))
    .toEqual({ ok: false, code: 'NO_ELIGIBLE_MEMBERS' })

  const played = await createMatchForDate(testDb, '2027-04-13')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, played.id))
  expect(await drawBagNow(testDb, { actorId: admin, matchId: played.id, now: early }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
  expect(await testDb.select().from(bagDuties)).toHaveLength(0)
})

it('creates one row when two admins draw at the same time', async () => {
  const [admin] = await makeMembers('Boss')
  await testDb.update(users).set({ role: 'admin' }).where(eq(users.id, admin))
  const { matchId } = await signedUpMatch('2027-03-30', ['Ana', 'Beto'])
  const early = new Date((await kickoffOf(matchId)).getTime() - 4 * 24 * 60 * 60_000)

  const results = await Promise.all([
    drawBagNow(testDb, { actorId: admin, matchId, now: early, random: () => 0 }),
    drawBagNow(testDb, { actorId: admin, matchId, now: early, random: () => 0 }),
  ])

  expect(results.filter(r => r.ok)).toHaveLength(1)
  expect(await testDb.select().from(bagDuties)).toHaveLength(1)
})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/domain/bag.test.ts`
Expected: FAIL — `drawBagNow` is not exported.

- [ ] **Step 3: Implement `drawBagNow` in `src/domain/bag.ts`**

First extract the write half of `ensureBagDuty` (eligibility query, credits, picks, `onConflictDoNothing` insert, race re-read) into a module-private helper with the same `BagDrawResult` shape, so both callers share it:

```ts
async function insertBagDuty(
  db: Db,
  match: typeof matches.$inferSelect,
  now: Date,
  random: () => number,
): Promise<BagDrawResult>
```

`ensureBagDuty` keeps its guards and returns the helper's result. Then:

```ts
export async function drawBagNow(
  db: Db,
  input: { actorId: string; matchId: number; now: Date; random?: () => number },
): Promise<Result<BagDuty, 'FORBIDDEN' | 'NOT_FOUND' | 'MATCH_FINISHED' | 'TOO_LATE' | 'ALREADY_DRAWN' | 'NO_ELIGIBLE_MEMBERS'>> {
  const { actorId, matchId, now, random = Math.random } = input

  const [actor] = await db.select({ role: users.role }).from(users).where(eq(users.id, actorId))
  if (actor?.role !== 'admin') return err('FORBIDDEN')

  const [match] = await db.select().from(matches).where(eq(matches.id, matchId))
  if (!match) return err('NOT_FOUND')
  if (match.status === 'cancelled' || match.status === 'played') return err('MATCH_FINISHED')
  if (now.getTime() >= match.kickoffAt.getTime()) return err('TOO_LATE')

  const [existing] = await db.select().from(bagDuties).where(eq(bagDuties.matchId, matchId))
  if (existing) return err('ALREADY_DRAWN')

  const drawn = await insertBagDuty(db, match, now, random)
  if (!drawn.duty) return err('NO_ELIGIBLE_MEMBERS')
  if (!drawn.created) return err('ALREADY_DRAWN')

  await writeAudit(db, {
    actorId,
    action: 'bag.draw',
    entity: 'bag_duty',
    entityId: String(drawn.duty.id),
    detail: { assignedMemberId: drawn.duty.assignedMemberId, backupMemberId: drawn.duty.backupMemberId },
    createdAt: now,
  })

  return ok(drawn.duty)
}
```

`users` is already imported through `matches`? Add `users` to the `@/db/schema` import. `writeAudit` already handles a `Db` executor (it takes an `Executor`), so no transaction is needed; the unique `bag_duties_match_id_unique` constraint is the real guard.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run tests/domain/bag.test.ts`
Expected: PASS.

- [ ] **Step 5: Verify and commit**

Run: `npx tsc --noEmit && npm run lint`
Expected: clean.

```bash
git add src/domain/bag.ts tests/domain/bag.test.ts
git commit -m "feat: manual bag draw domain function"
```

---

### Task 5: Manual draw action, button and copy

**Files:**
- Modify: `src/app/actions/admin.ts` (`drawBagDutyAction`)
- Modify: `src/components/BagDutyForm.tsx`
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `messages/{he,en,es}.json`
- Test: `tests/domain/adminMatchActions.test.ts`

**Interfaces:**
- Consumes: `drawBagNow` (Task 4), `resolveBagDrawAt` (Task 2), `notifyBagDuty` and `defaultTransport`.
- Produces: `drawBagDutyAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult>`.

- [ ] **Step 1: Write the failing action test**

In `tests/domain/adminMatchActions.test.ts` (add `bagDuties` to the schema import, `drawBagDutyAction` to the action import, `notifyBagDuty` to the notifications import):

```ts
it('draws on demand, pushes once and stays quiet on the scheduled path', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const match = await createMatchForDate(testDb, '2027-03-30')
  for (const name of ['Ana', 'Beto']) {
    const { member } = await createMember(testDb, { name })
    await savePushSubscription(testDb, { memberId: member.id, endpoint: `https://push/${member.id}`, p256dh: 'k', auth: 'a' })
    const signed = await signup(testDb, { memberId: member.id, matchId: match.id, now: match.signupOpensAt })
    if (!signed.ok) throw new Error(signed.code)
  }
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const form = new FormData()
  form.set('matchId', String(match.id))
  expect(await drawBagDutyAction(null, form)).toEqual({ ok: true })

  const [duty] = await testDb.select().from(bagDuties)
  expect(duty.matchId).toBe(match.id)
  expect(defaultTransport).toHaveBeenCalledTimes(2)
  expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)

  // The scheduled path claims the same event key, so nothing is pushed twice.
  expect(await notifyBagDuty(testDb, { match, duty, transport: defaultTransport, now: new Date() })).toBe(0)
  expect(defaultTransport).toHaveBeenCalledTimes(2)

  const again = new FormData()
  again.set('matchId', String(match.id))
  expect(await drawBagDutyAction(null, again)).toEqual({ ok: false, code: 'ALREADY_DRAWN' })
})
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run tests/domain/adminMatchActions.test.ts`
Expected: FAIL — `drawBagDutyAction` is not exported.

- [ ] **Step 3: Implement the action in `src/app/actions/admin.ts`**

```ts
export async function drawBagDutyAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const admin = await requireAdmin()
  const db = getDb()

  const matchId = positiveId(formData.get('matchId'))
  if (matchId === null) return { ok: false, code: 'NOT_FOUND' }

  const now = new Date()
  const result = await drawBagNow(db, { actorId: admin.id, matchId, now })
  if (!result.ok) return toActionResult(result)

  const match = await getMatch(db, matchId)
  if (match) {
    try {
      await notifyBagDuty(db, { match, duty: result.value, transport: defaultTransport, now })
    } catch (error) {
      console.error('bag duty push failed', error)
    }
  }

  revalidateMatch(matchId)
  return { ok: true }
}
```

Add `drawBagNow` to the `@/domain/bag` import and `getMatch` to the `@/domain/matches` import.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run tests/domain/adminMatchActions.test.ts`
Expected: PASS.

- [ ] **Step 5: Add the button and the scheduled-time line**

`src/components/BagDutyForm.tsx`: add `canDraw: boolean` and `drawAt: string` props, a second `useActionState(drawBagDutyAction, null)` pair named `drawState` / `drawFormAction` (keep the existing `state` / `formAction` for the record form), and render above the record form:

```tsx
<p className="text-sm text-muted">{t('admin.match.bag.scheduled', { time: drawAt })}</p>

{canDraw && (
  <form action={drawFormAction}>
    <input type="hidden" name="matchId" value={matchId} />
    <SubmitButton label={t('admin.match.bag.drawNow')} pendingLabel={t('admin.match.bag.drawing')} primary />
  </form>
)}
```

Render the draw form's `state?.ok === false` inline message with the same `errors.*` lookup the record form uses. Keep the existing record form and its `disabled` behaviour untouched.

`src/app/admin/matches/[id]/page.tsx`: compute and pass:

```tsx
const drawAt = resolveBagDrawAt(current, settings)
const canDraw = bagDuty === null && !finished && now < current.kickoffAt
```

Render the card when `canRecordBag || canDraw` (replace the current `{canRecordBag && (` condition), passing `canDraw={canDraw}` and `drawAt={formatMatchDate(drawAt, locale)}`.

- [ ] **Step 6: Add the copy and the error codes**

`messages/en.json` → `admin.match.bag`:

```json
"scheduled": "Draws automatically: {time}.",
"drawNow": "Draw now",
"drawing": "Drawing…"
```

`messages/en.json` → `errors`:

```json
"TOO_LATE": "The draw must happen before kickoff.",
"ALREADY_DRAWN": "A draw already ran for this match.",
"NO_ELIGIBLE_MEMBERS": "Nobody confirmed is eligible to take the bag yet.",
```

`messages/he.json` → `admin.match.bag`:

```json
"scheduled": "הגרלה אוטומטית: {time}.",
"drawNow": "הגרל עכשיו",
"drawing": "מגריל…"
```

`messages/he.json` → `errors`:

```json
"TOO_LATE": "אפשר להגריל רק לפני השריקה.",
"ALREADY_DRAWN": "כבר בוצעה הגרלה למשחק הזה.",
"NO_ELIGIBLE_MEMBERS": "אין עדיין משתתפים מאושרים להגרלה.",
```

`messages/es.json` → `admin.match.bag`:

```json
"scheduled": "Sorteo automático: {time}.",
"drawNow": "Sortear ahora",
"drawing": "Sorteando…"
```

`messages/es.json` → `errors`:

```json
"TOO_LATE": "El sorteo debe hacerse antes del inicio.",
"ALREADY_DRAWN": "Ya se sorteó este partido.",
"NO_ELIGIBLE_MEMBERS": "Todavía no hay jugadores confirmados para sortear.",
```

- [ ] **Step 7: Verify everything**

Run: `npx tsc --noEmit && npm run lint && npm run check:i18n && npm test`
Expected: no type or lint errors, i18n keys consistent across locales, full suite PASS (Postgres running).

- [ ] **Step 8: Commit**

```bash
git add src/app/actions/admin.ts src/components/BagDutyForm.tsx 'src/app/admin/matches/[id]/page.tsx' messages tests/domain/adminMatchActions.test.ts
git commit -m "feat: manual bag draw button on the admin match page"
```
