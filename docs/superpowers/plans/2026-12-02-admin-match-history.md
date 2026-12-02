# Admin Match History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a full archive of past matches in the admin area so an admin can open any earlier match and record guest payments.

**Architecture:** A new domain query `listPastMatches` selects played matches and matches more than six hours past kickoff, newest first. A new server-rendered page at `/admin/matches` lists them with links into the existing match page, and the admin nav gains a "Matches" tab.

**Tech Stack:** Next.js App Router, React 19 server components, Drizzle ORM, next-intl, Vitest with `react-dom/static` prerender tests.

**Spec:** `docs/superpowers/specs/2026-12-02-admin-match-history-design.md`

## Global Constraints

- Start Postgres before any test run: `docker compose up -d db`.
- Tests load `.env.test`; `TEST_DATABASE_URL` must point at a disposable DB.
- No schema or migration changes in this plan.
- New copy must be added to all three locale files (`messages/he.json`, `messages/en.json`, `messages/es.json`); Hebrew is RTL.
- Use logical Tailwind utilities (`ms-`, `me-`, `ps-`, `pe-`); `tests/unit/rtl.test.ts` fails on `ml-`/`mr-`/`pl-`/`pr-` inside `src/`.
- Wrap user-supplied text (venue names) in `<bdi>`.
- Verify with `npx tsc --noEmit` (there is no `typecheck` script) and `npm run lint`.
- Domain functions take `db` and an explicit `now: Date`.

## Review Focus

- A match the tick marks `played` three hours after kickoff must appear in the archive immediately, even though it is still inside the six-hour window — test in Task 1.
- A match exactly six hours past kickoff must not yet be in the archive; one minute later it must be — boundary test in Task 1.
- Future matches must never appear in the archive — test in Task 1.
- A cancelled match from the past must appear in the archive — test in Task 1.
- An empty archive must render the empty state rather than an empty card or a crash — test in Task 2.

---

### Task 1: `listPastMatches` domain query

**Files:**
- Modify: `src/domain/matches.ts:1` (drizzle imports) and after `listUpcomingMatches` (`src/domain/matches.ts:323`)
- Test: `tests/domain/matches.test.ts`

**Interfaces:**
- Consumes: `matches` table (`status`, `kickoffAt`), `Db`.
- Produces: `export async function listPastMatches(db: Db, now: Date): Promise<Match[]>`

- [ ] **Step 1: Write the failing tests**

In `tests/domain/matches.test.ts`, add `listPastMatches` to the existing import from `@/domain/matches`, then append:

```ts
describe('listPastMatches', () => {
  it('lists played matches immediately and older matches newest first', async () => {
    const older = await createMatchForDate(testDb, '2027-02-23')
    const played = await createMatchForDate(testDb, '2027-03-30')
    await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, played.id))
    const upcoming = await createMatchForDate(testDb, '2027-04-06')

    // Played three hours ago: still inside the six-hour window, but status is played.
    const now = new Date(played.kickoffAt.getTime() + 3 * 3600_000)
    const list = await listPastMatches(testDb, now)

    expect(list.map(m => m.id)).toEqual([played.id, older.id])
    expect(list.map(m => m.id)).not.toContain(upcoming.id)
  })

  it('keeps a match out of history until it is more than six hours past kickoff', async () => {
    const match = await createMatchForDate(testDb, '2027-03-30')
    const exactlySixHours = new Date(match.kickoffAt.getTime() + 6 * 3600_000)

    expect(await listPastMatches(testDb, exactlySixHours)).toEqual([])

    const oneMinuteLater = new Date(exactlySixHours.getTime() + 60_000)
    expect((await listPastMatches(testDb, oneMinuteLater)).map(m => m.id)).toEqual([match.id])
  })

  it('includes cancelled matches once they are in the past', async () => {
    const cancelled = await createMatchForDate(testDb, '2027-03-30')
    await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, cancelled.id))

    const now = new Date(cancelled.kickoffAt.getTime() + 6 * 3600_000 + 60_000)
    expect((await listPastMatches(testDb, now)).map(m => m.id)).toEqual([cancelled.id])
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/matches.test.ts`

Expected: FAIL — `listPastMatches` is not exported (`TypeError: listPastMatches is not a function`).

- [ ] **Step 3: Implement `listPastMatches`**

In `src/domain/matches.ts`, add `lt` and `or` to the drizzle import on line 1:

```ts
import { and, asc, count, desc, DrizzleQueryError, eq, gte, inArray, lt, or } from 'drizzle-orm'
```

Add after `listUpcomingMatches`:

```ts
/**
 * Matches that belong in the admin archive. Played matches are included
 * immediately because the tick marks them played three hours after kickoff,
 * while the upcoming list keeps them for six; the kickoff cutoff keeps the
 * two lists from overlapping. Newest first.
 */
export async function listPastMatches(db: Db, now: Date): Promise<Match[]> {
  const threshold = new Date(now.getTime() - 6 * 60 * 60 * 1000)

  return db
    .select()
    .from(matches)
    .where(
      or(
        eq(matches.status, 'played'),
        lt(matches.kickoffAt, threshold),
      )
    )
    .orderBy(desc(matches.kickoffAt))
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/matches.test.ts`

Expected: PASS, including the three new `listPastMatches` tests.

- [ ] **Step 5: Type-check and commit**

Run: `npx tsc --noEmit`
Expected: no errors.

```bash
git add src/domain/matches.ts tests/domain/matches.test.ts
git commit -m "feat: add listPastMatches domain query"
```

---

### Task 2: Archive page, admin nav tab and copy

**Files:**
- Create: `src/app/admin/matches/page.tsx`
- Create: `tests/domain/adminMatchesPage.test.tsx`
- Modify: `src/components/AdminNav.tsx:25-43`
- Modify: `messages/he.json`, `messages/en.json`, `messages/es.json` (under `admin.nav` and a new `admin.matches` object)
- Modify: `tests/unit/adminLayout.test.tsx:24-32`

**Interfaces:**
- Consumes: `listPastMatches(db, now)` from Task 1; `phaseAt(match, now)` from `@/domain/matchView`; `formatMatchDate(date, locale)` from `@/lib/time`; `requireAdmin()` from `@/lib/auth`.
- Produces: route `/admin/matches`; nav link `href="/admin/matches"`.

- [ ] **Step 1: Add the copy keys**

In each locale file add `"matches"` to `admin.nav` and a new `admin.matches` object. Use exactly:

`messages/en.json`:

```json
"nav": { "dashboard": "Dashboard", "members": "Members", "matches": "Matches", "money": "Money", "settings": "Settings", "audit": "Audit log" },
"matches": { "title": "Past matches", "empty": "No past matches yet." }
```

`messages/he.json`:

```json
"nav": { "dashboard": "לוח בקרה", "members": "חברים", "matches": "משחקים", "money": "כספים", "settings": "הגדרות", "audit": "יומן פעולות" },
"matches": { "title": "משחקים קודמים", "empty": "אין משחקים קודמים." }
```

`messages/es.json`:

```json
"nav": { "dashboard": "Panel", "members": "Miembros", "matches": "Partidos", "money": "Pagos", "settings": "Configuración", "audit": "Registro" },
"matches": { "title": "Partidos anteriores", "empty": "Aún no hay partidos anteriores." }
```

Keep the surrounding `admin` object's other sections untouched. Place `matches` next to the existing `members` section.

- [ ] **Step 2: Write the failing page test**

Create `tests/domain/adminMatchesPage.test.tsx`:

```tsx
import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { matches } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { formatMatchDate } from '@/lib/time'
import { requireAdmin } from '@/lib/auth'
import { resetDb, testDb } from '../db'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2027-04-07T10:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

it('lists past matches newest first with a link to each match', async () => {
  const older = await createMatchForDate(testDb, '2027-03-23')
  const newer = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, older.id))
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, newer.id))
  const upcoming = await createMatchForDate(testDb, '2027-04-13')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchesPage } = await import('@/app/admin/matches/page')
  const html = await renderHtml(await AdminMatchesPage())

  expect(html).toContain('admin.matches.title')
  expect(html).toContain(`href="/admin/matches/${older.id}"`)
  expect(html).toContain(`href="/admin/matches/${newer.id}"`)
  expect(html).not.toContain(`href="/admin/matches/${upcoming.id}"`)
  expect(html.indexOf(formatMatchDate(newer.kickoffAt, 'en')))
    .toBeLessThan(html.indexOf(formatMatchDate(older.kickoffAt, 'en')))
})

it('shows the empty state when nothing has been played', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchesPage } = await import('@/app/admin/matches/page')
  const html = await renderHtml(await AdminMatchesPage())

  expect(html).toContain('admin.matches.empty')
  expect(html).not.toContain('href="/admin/matches/')
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/domain/adminMatchesPage.test.tsx`

Expected: FAIL — cannot resolve `@/app/admin/matches/page`.

- [ ] **Step 4: Create the archive page**

Create `src/app/admin/matches/page.tsx`. Follow the row markup used on the admin dashboard (`src/app/admin/page.tsx:45-68`), with one `Card` around the list:

```tsx
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { getDb } from '@/db'
import { listPastMatches } from '@/domain/matches'
import { phaseAt } from '@/domain/matchView'
import { requireAdmin } from '@/lib/auth'
import { formatMatchDate } from '@/lib/time'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'

export default async function AdminMatchesPage() {
  await requireAdmin()
  const db = getDb()
  const now = new Date()

  const [pastMatches, locale, t, tm] = await Promise.all([
    listPastMatches(db, now),
    getLocale(),
    getTranslations('admin'),
    getTranslations('match'),
  ])

  return (
    <div className="space-y-6">
      <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink">{t('matches.title')}</h1>

      {pastMatches.length === 0 ? (
        <EmptyState icon="calendar" title={t('matches.empty')} />
      ) : (
        <Card variant="default" padding="lg" className="space-y-3">
          <ul className="space-y-3">
            {pastMatches.map((match) => {
              const phase = phaseAt(match, now)
              return (
                <li
                  key={match.id}
                  className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-line bg-surface p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <p className="text-lg font-semibold text-ink">
                      <time dateTime={match.kickoffAt.toISOString()}>{formatMatchDate(match.kickoffAt, locale)}</time>
                    </p>
                    <p className="text-sm font-medium text-muted">
                      <bdi>{match.venue || tm('venueTbd')}</bdi>
                    </p>
                    <Badge variant={phase === 'cancelled' ? 'danger' : 'secondary'}>
                      {tm(`phase.${phase}`)}
                    </Badge>
                  </div>
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/admin/matches/${match.id}`}>{t('dashboard.manageMatch')}</Link>
                  </Button>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </div>
  )
}
```

- [ ] **Step 5: Run the page test to verify it passes**

Run: `npx vitest run tests/domain/adminMatchesPage.test.tsx`

Expected: PASS (both tests).

- [ ] **Step 6: Add the nav tab**

In `src/components/AdminNav.tsx`, add a `Matches` link between Members and Money:

```tsx
<Link href="/admin/matches" className={linkClass(isActive('/admin/matches'))}>
  {t('nav.matches')}
</Link>
```

The existing `isActive` uses `pathname.startsWith`, so an individual match page also highlights this tab.

- [ ] **Step 7: Extend the nav test**

In `tests/unit/adminLayout.test.tsx`, inside `it('keeps the admin tabs around the page content')`, add:

```tsx
expect(html).toContain('href="/admin/matches"')
```

- [ ] **Step 8: Run the nav test and lint**

Run: `npx vitest run tests/unit/adminLayout.test.tsx`
Expected: PASS.

Run: `npx tsc --noEmit`
Expected: no errors.

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 9: Commit**

```bash
git add src/app/admin/matches/page.tsx tests/domain/adminMatchesPage.test.tsx \
  src/components/AdminNav.tsx tests/unit/adminLayout.test.tsx \
  messages/he.json messages/en.json messages/es.json
git commit -m "feat: add admin past matches archive page"
```
