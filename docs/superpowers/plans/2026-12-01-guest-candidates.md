# Guest Candidates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace direct guest sign-up with a per-match candidate list that only admins can turn into guest entries.

**Architecture:** A dedicated `guest_candidates` table keeps candidates out of every capacity, queue and billing query. A new `src/domain/guestCandidates.ts` owns propose/withdraw/approve/reject and creates a normal `entries` guest row only on approval. Member and admin UI read the same table through scoped list functions; decisions send a new `guest_candidate` push.

**Tech Stack:** Next.js App Router, React 19, TypeScript, Drizzle ORM, Postgres 17, next-intl, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-guest-candidates-design.md`

## Global Constraints

- Start Postgres before any test run: `docker compose up -d db`. Tests replay migrations on `TEST_DATABASE_URL`.
- Times are Asia/Jerusalem from `weekSchedule`: signup Friday 09:00, guest phase Monday 14:00, lock Tuesday 14:00. Use `isLocked`/match times, never the server timezone.
- Domain functions take `db` and an explicit `now`, return `Result<T, CODE>` with `ok`/`err`, and run mutations in a transaction.
- Lock order: match row, then user rows in ascending id order, then candidates/entries.
- `guestPhaseAt` gates approval only. Rejection and withdrawal may happen before it.
- Pre-lock approval creates a `confirmed` guest entry with a free spot, otherwise a `queued` entry. Post-lock approval creates a `confirmed` entry over capacity and requires a reason.
- New error code is `CANDIDATE_NOT_PENDING` in all three message files; do not touch the existing `NOT_PENDING`.
- Copy lives in `messages/{he,en,es}.json`; Hebrew is RTL. Use `ms-`/`me-`/`ps-`/`pe-`, never `ml-`/`mr-`/`pl-`/`pr-`.
- Every schema change needs `npm run db:generate`, and both `drizzle/*.sql` and `drizzle/meta/*` are committed.
- Add `guest_candidates` to the `tables` array in `tests/db.ts`.
- Push is best-effort: catch notification failures in actions and never undo the decision.
- Money is integer agorot; this feature does not change billing.

## Review Focus

- **Member privacy:** a member must never see another member's candidates. Pinned in Task 2 (list isolation) and Task 6 (home page).
- **Capacity leakage:** a pending candidate must never occupy a spot, appear on the roster or get billed. Pinned in Task 2 and Task 3.
- **Post-lock override:** approval after lock must require a reason and create a confirmed entry even when full. Pinned in Task 3.
- **Duplicate decisions:** a retried approve/reject must not create a second entry or send a second push. Pinned in Tasks 3, 4 and 5.
- **Match deletion:** deleting a match with pending and approved candidates must not fail on foreign keys. Pinned in Task 3.

---

### Task 1: Schema, migration and test wiring

**Files:**
- Modify: `src/db/schema.ts` (add `guestCandidateStatusEnum` and `guestCandidates` after `entries`)
- Modify: `tests/db.ts` (add `guest_candidates`)
- Create: `tests/domain/guestCandidatesSchema.test.ts`
- Generate: `drizzle/*.sql`, `drizzle/meta/*`

**Interfaces:**
- Produces: `guestCandidates` table and `GuestCandidate` row shape (`id`, `matchId`, `proposerMemberId`, `guestName`, `status`, `entryId`, `decidedBy`, `decidedAt`, `createdAt`, `updatedAt`).

- [ ] **Step 1: Write the failing schema test**

```ts
import { beforeEach, expect, it } from 'vitest'
import { guestCandidates } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { resetDb, testDb } from '../db'

beforeEach(resetDb)

it('stores a pending candidate', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  const [candidate] = await testDb.insert(guestCandidates).values({
    matchId: match.id, proposerMemberId: member.id, guestName: 'Dani',
  }).returning()

  expect(candidate).toMatchObject({
    status: 'pending', entryId: null, decidedBy: null, decidedAt: null,
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/guestCandidatesSchema.test.ts`
Expected: FAIL — `guestCandidates` is not exported.

- [ ] **Step 3: Add the enum and table**

In `src/db/schema.ts`, after `entries`:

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

- [ ] **Step 4: Generate and commit the migration**

Run: `npm run db:generate`
Expected: one migration containing `guest_candidate_status`, the table and its indexes.

Add `'guest_candidates'` to the `tables` array in `tests/db.ts`, before `'entries'`.

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/domain/guestCandidatesSchema.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/db/schema.ts tests/db.ts tests/domain/guestCandidatesSchema.test.ts drizzle
git commit -m "feat: add guest candidates schema"
```

---

### Task 2: Propose, withdraw and list candidates

**Files:**
- Create: `src/domain/guestCandidates.ts`
- Create: `tests/domain/guestCandidates.test.ts`
- Modify: `messages/{he,en,es}.json` (add `errors.CANDIDATE_NOT_PENDING`)

**Interfaces:**
- Consumes: `guestCandidates`, `matches`, `users`, `entries` from Task 1; `lockMatch`/`isLocked` from `src/domain/entries.ts`.
- Produces:
  - `type GuestCandidate = typeof guestCandidates.$inferSelect`
  - `type GuestCandidateView = GuestCandidate & { proposerName: string | null; entryStatus: Entry['status'] | null }`
  - `proposeGuestCandidate(db, { proposerMemberId, matchId, name, now })`
  - `withdrawGuestCandidate(db, { candidateId, actorMemberId, now })`
  - `listMyGuestCandidates(db, { matchId, memberId })`
  - `listGuestCandidates(db, matchId)`

- [ ] **Step 1: Write the failing tests**

```ts
import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { entries, guestCandidates, matches } from '@/db/schema'
import { confirmedCount } from '@/domain/entries'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import {
  listGuestCandidates, listMyGuestCandidates, proposeGuestCandidate, withdrawGuestCandidate,
} from '@/domain/guestCandidates'
import { resetDb, testDb } from '../db'

const signupOpen = new Date('2027-03-26T06:00:00Z')
const guestOpen = new Date('2027-03-29T11:00:00Z')
const lockAt = new Date('2027-03-30T11:00:00Z')
beforeEach(resetDb)

async function setup() {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: ben } = await createMember(testDb, { name: 'Ben' })
  return { match, ana, ben }
}

it('opens proposals with signup and closes them at lock', async () => {
  const { match, ana } = await setup()
  const input = { proposerMemberId: ana.id, matchId: match.id, name: 'Dani' }
  expect(await proposeGuestCandidate(testDb, { ...input, now: new Date('2027-03-26T05:59:00Z') }))
    .toEqual({ ok: false, code: 'NOT_OPEN' })
  expect(await proposeGuestCandidate(testDb, { ...input, name: ' Dani ', now: signupOpen }))
    .toMatchObject({ ok: true, value: { guestName: 'Dani', status: 'pending', proposerMemberId: ana.id } })
  expect(await proposeGuestCandidate(testDb, { ...input, now: lockAt }))
    .toEqual({ ok: false, code: 'MATCH_LOCKED' })
  expect(await confirmedCount(testDb, match.id)).toBe(0)
  expect(await testDb.select().from(entries)).toEqual([])
})

it('rejects blank and over-long names but allows duplicate names', async () => {
  const { match, ana } = await setup()
  const input = { proposerMemberId: ana.id, matchId: match.id, now: signupOpen }
  expect(await proposeGuestCandidate(testDb, { ...input, name: ' \t ' }))
    .toEqual({ ok: false, code: 'INVALID_NAME' })
  expect(await proposeGuestCandidate(testDb, { ...input, name: 'x'.repeat(121) }))
    .toEqual({ ok: false, code: 'INVALID_NAME' })
  expect((await proposeGuestCandidate(testDb, { ...input, name: 'Dani' })).ok).toBe(true)
  expect((await proposeGuestCandidate(testDb, { ...input, name: 'Dani' })).ok).toBe(true)
})

it('keeps candidates private and lists them in arrival order', async () => {
  const { match, ana, ben } = await setup()
  const make = (id: string, name: string) => proposeGuestCandidate(testDb, {
    proposerMemberId: id, matchId: match.id, name, now: signupOpen,
  })
  await make(ana.id, 'Dani')
  await make(ben.id, 'Eli')
  await make(ana.id, 'Noa')

  const mine = await listMyGuestCandidates(testDb, { matchId: match.id, memberId: ana.id })
  expect(mine.map(c => c.guestName)).toEqual(['Dani', 'Noa'])
  expect(mine.every(c => c.proposerMemberId === ana.id)).toBe(true)

  const all = await listGuestCandidates(testDb, match.id)
  expect(all.map(c => [c.guestName, c.proposerName]))
    .toEqual([['Dani', 'Ana'], ['Eli', 'Ben'], ['Noa', 'Ana']])
})

it('lets only the proposer withdraw a pending candidate, even after lock', async () => {
  const { match, ana, ben } = await setup()
  const made = await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen,
  })
  if (!made.ok) throw new Error(made.code)
  const id = made.value.id
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ben.id, now: signupOpen }))
    .toEqual({ ok: false, code: 'NOT_OWNER' })
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ana.id, now: lockAt }))
    .toMatchObject({ ok: true, value: { status: 'withdrawn' } })
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ana.id, now: lockAt }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })
  await testDb.update(guestCandidates).set({ status: 'approved' }).where(eq(guestCandidates.id, id))
  expect(await withdrawGuestCandidate(testDb, { candidateId: id, actorMemberId: ana.id, now: lockAt }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })

  const another = await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Eli', now: signupOpen,
  })
  if (!another.ok) throw new Error(another.code)
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await withdrawGuestCandidate(testDb, { candidateId: another.value.id, actorMemberId: ana.id, now: lockAt }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})

it('refuses proposals for cancelled and played matches', async () => {
  const { match, ana } = await setup()
  await testDb.update(matches).set({ status: 'cancelled' }).where(eq(matches.id, match.id))
  expect(await proposeGuestCandidate(testDb, { proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen }))
    .toEqual({ ok: false, code: 'MATCH_CANCELLED' })
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await proposeGuestCandidate(testDb, { proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/guestCandidates.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the module**

Implement in `src/domain/guestCandidates.ts` with these signatures:

```ts
export function proposeGuestCandidate(
  db: Db, input: { proposerMemberId: string; matchId: number; name: string; now: Date },
): Promise<Result<GuestCandidate, 'MATCH_CANCELLED' | 'MATCH_FINISHED' | 'MATCH_LOCKED' | 'NOT_OPEN' | 'INVALID_NAME'>>

export function withdrawGuestCandidate(
  db: Db, input: { candidateId: number; actorMemberId: string; now: Date },
): Promise<Result<GuestCandidate, 'NOT_FOUND' | 'NOT_OWNER' | 'CANDIDATE_NOT_PENDING' | 'MATCH_FINISHED'>>

export function listMyGuestCandidates(
  db: Db, input: { matchId: number; memberId: string },
): Promise<GuestCandidateView[]>

export function listGuestCandidates(db: Db, matchId: number): Promise<GuestCandidateView[]>
```

Rules:

- `proposeGuestCandidate`: lock the match with `lockMatch`; check `cancelled`, `played`, then `isLocked(match, now)`, then `now < signupOpensAt`; trim and validate `0 < length <= 120`; insert `pending` with `createdAt: now` and `updatedAt: now`.
- `withdrawGuestCandidate`: a `lockMatchForCandidate(tx, candidateId)` helper mirrors `lockMatchForEntry` — scalar read of `guestCandidates.matchId`, then `SELECT matches ... FOR UPDATE`; then lock the candidate row `FOR UPDATE`; check owner, `pending`, then match `played`/`cancelled`; update to `withdrawn`.
- `listMyGuestCandidates`: left-join `entries` on `entryId` for `entryStatus`, filter match and proposer, order by `createdAt`, `id`; return `proposerName: null`.
- `listGuestCandidates`: left-join `users` for `proposerName` and `entries` for `entryStatus`, order the same way.
- Add `errors.CANDIDATE_NOT_PENDING` to `messages/he.json`, `messages/en.json`, `messages/es.json` with copy meaning "This candidate has already been decided."

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/guestCandidates.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/guestCandidates.ts tests/domain/guestCandidates.test.ts messages
git commit -m "feat: propose and withdraw guest candidates"
```

---

### Task 3: Admin decisions, audit and match deletion

**Files:**
- Modify: `src/domain/guestCandidates.ts` (add approve/reject)
- Modify: `src/domain/matches.ts` (`deleteMatch` removes candidates before entries)
- Create: `tests/domain/guestCandidateDecisions.test.ts`

**Interfaces:**
- Consumes: Task 2 module and `remainingSpots`, `lockAdminActor`, `isValidReason`, `writeAudit`.
- Produces:
  - `approveGuestCandidate(db, { candidateId, actorId, now, reason }) -> Promise<Result<{ candidate: GuestCandidate; entry: Entry }, ...>>`
  - `rejectGuestCandidate(db, { candidateId, actorId, now }) -> Promise<Result<GuestCandidate, ...>>`

- [ ] **Step 1: Write the failing tests**

```ts
import { eq } from 'drizzle-orm'
import { beforeEach, expect, it } from 'vitest'
import { auditLog, entries, guestCandidates, matches, users } from '@/db/schema'
import { confirmedCount } from '@/domain/entries'
import { approveGuestCandidate, proposeGuestCandidate, rejectGuestCandidate } from '@/domain/guestCandidates'
import { createMatchForDate, deleteMatch } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { resetDb, testDb } from '../db'

const signupOpen = new Date('2027-03-26T06:00:00Z')
const guestOpen = new Date('2027-03-29T11:00:00Z')
const afterLock = new Date('2027-03-30T11:01:00Z')
beforeEach(resetDb)

async function setup() {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: boss } = await createMember(testDb, { name: 'Boss', role: 'admin' })
  const proposed = await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Dani', now: signupOpen,
  })
  if (!proposed.ok) throw new Error(proposed.code)
  return { match, ana, boss, candidate: proposed.value }
}

async function fillRoster(matchId: number) {
  const players = await testDb.insert(users).values(
    Array.from({ length: 14 }, (_, i) => ({ name: `P${i}`, status: 'active' as const })),
  ).returning()
  await testDb.insert(entries).values(players.map(p => ({
    matchId, memberId: p.id, kind: 'member' as const, status: 'confirmed' as const,
  })))
}

it('gates approval at the guest phase and rejects non-admins', async () => {
  const { match, boss, ana, candidate } = await setup()
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: signupOpen, reason: '' }))
    .toEqual({ ok: false, code: 'GUEST_PHASE_CLOSED' })
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: ana.id, now: guestOpen, reason: '' }))
    .toEqual({ ok: false, code: 'FORBIDDEN' })
  await testDb.update(matches).set({ status: 'played' }).where(eq(matches.id, match.id))
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
  expect(await rejectGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen }))
    .toEqual({ ok: false, code: 'MATCH_FINISHED' })
})

it('approves onto the roster with a free spot and audits the decision', async () => {
  const { match, boss, ana, candidate } = await setup()
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toMatchObject({
      ok: true,
      value: {
        candidate: { status: 'approved', entryId: expect.any(Number), decidedBy: boss.id },
        entry: { kind: 'guest', status: 'confirmed', guestName: 'Dani', hostMemberId: ana.id, memberId: null },
      },
    })
  expect(await confirmedCount(testDb, match.id)).toBe(1)
  const [audit] = await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_candidate.approve'))
  expect(audit).toMatchObject({ actorId: boss.id, entity: 'guest_candidate', entityId: String(candidate.id) })
})

it('queues the guest when the roster is full and is one-shot', async () => {
  const { match, boss, candidate } = await setup()
  await fillRoster(match.id)
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toMatchObject({ ok: true, value: { entry: { status: 'queued' } } })
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })
  expect(await testDb.select().from(entries).where(eq(entries.kind, 'guest'))).toHaveLength(1)
})

it('requires a reason after lock and allows an over-capacity override', async () => {
  const { match, boss, candidate } = await setup()
  await fillRoster(match.id)
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: afterLock, reason: ' ' }))
    .toEqual({ ok: false, code: 'INVALID_REASON' })
  expect(await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: afterLock, reason: 'Late add' }))
    .toMatchObject({ ok: true, value: { entry: { status: 'confirmed' } } })
})

it('rejects before the guest phase and never creates an entry', async () => {
  const { boss, candidate } = await setup()
  expect(await rejectGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: signupOpen }))
    .toMatchObject({ ok: true, value: { status: 'rejected', decidedBy: boss.id } })
  expect(await testDb.select().from(entries)).toEqual([])
  expect(await rejectGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: signupOpen }))
    .toEqual({ ok: false, code: 'CANDIDATE_NOT_PENDING' })
  expect(await testDb.select().from(auditLog).where(eq(auditLog.action, 'guest_candidate.reject')))
    .toHaveLength(1)
})

it('lets only one concurrent approval win', async () => {
  const { boss, candidate } = await setup()
  const results = await Promise.all([
    approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }),
    approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' }),
  ])
  expect(results.filter(r => r.ok)).toHaveLength(1)
  expect(results.filter(r => !r.ok)).toEqual([{ ok: false, code: 'CANDIDATE_NOT_PENDING' }])
  expect(await testDb.select().from(entries).where(eq(entries.kind, 'guest'))).toHaveLength(1)
})

it('deletes a match with pending and approved candidates', async () => {
  const { match, ana, boss, candidate } = await setup()
  await approveGuestCandidate(testDb, { candidateId: candidate.id, actorId: boss.id, now: guestOpen, reason: '' })
  await proposeGuestCandidate(testDb, {
    proposerMemberId: ana.id, matchId: match.id, name: 'Eli', now: signupOpen,
  })
  expect(await deleteMatch(testDb, { actorId: boss.id, matchId: match.id, now: guestOpen }))
    .toMatchObject({ ok: true })
  expect(await testDb.select().from(guestCandidates)).toEqual([])
  expect(await testDb.select().from(entries)).toEqual([])
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/guestCandidateDecisions.test.ts`
Expected: FAIL — `approveGuestCandidate` and `rejectGuestCandidate` are not exported; match deletion violates the candidate foreign key.

- [ ] **Step 3: Implement decisions and deletion**

`approveGuestCandidate` transaction:

1. Scalar-read the candidate to get `matchId` and `proposerMemberId`; lock the match; missing → `NOT_FOUND`.
2. Lock `[...new Set([actorId, proposerMemberId])].sort()` ascending with `SELECT ... FROM users ... FOR UPDATE`, recording the actor's role; not admin → `FORBIDDEN`.
3. Lock the candidate row; missing → `NOT_FOUND`; match `played`/`cancelled` → `MATCH_FINISHED`.
4. `now < match.guestPhaseAt` → `GUEST_PHASE_CLOSED`; status not `pending` → `CANDIDATE_NOT_PENDING`.
5. `locked = match.status === 'locked' || now >= match.lockAt`.
6. If locked: invalid reason → `INVALID_REASON`; status `confirmed`. Else status is `confirmed` when `remainingSpots(tx, match) > 0`, else `queued`.
7. Insert the guest entry with `hostMemberId: candidate.proposerMemberId`; update the candidate (`approved`, `entryId`, `decidedBy`, `decidedAt`, `updatedAt`). Do not call `offerNext`: the entry is either confirmed because `remainingSpots` was positive or queued behind the existing queue.
8. `writeAudit` action `guest_candidate.approve` with `{ guestName, proposerMemberId, entryId, entryStatus, reason }`.

`rejectGuestCandidate`: same locking with the actor only; no guest-phase gate; set `rejected`, `decidedBy`, `decidedAt`, `updatedAt`; audit `guest_candidate.reject` with `{ guestName, proposerMemberId }`.

In `deleteMatch`, before deleting entries:

```ts
await tx.delete(guestCandidates).where(eq(guestCandidates.matchId, matchId))
```

Import `guestCandidates` in `src/domain/matches.ts`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/guestCandidateDecisions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/domain/guestCandidates.ts src/domain/matches.ts tests/domain/guestCandidateDecisions.test.ts
git commit -m "feat: approve and reject guest candidates"
```

---

### Task 4: Decision notifications and copy

**Files:**
- Modify: `src/db/schema.ts` (add `'guest_candidate'` to `notificationCategoryEnum`)
- Modify: `src/lib/notificationCopy.ts`
- Modify: `src/domain/notifications.ts`
- Modify: `messages/{he,en,es}.json` (`notifications.categories.guest_candidate`, reworded `guest_phase` copy)
- Modify: `tests/domain/notifications.test.ts`
- Generate: `drizzle/*.sql`, `drizzle/meta/*`

**Interfaces:**
- Consumes: `GuestCandidate` from Task 2; `sendMemberNotification`, `buildNotification`.
- Produces: `notificationCategoryEnum` accepts `'guest_candidate'`; `notifyGuestCandidateDecision(db, { candidate, entryStatus, transport, now }): Promise<boolean>`; copy keys `guest_candidate_approved`, `guest_candidate_queued`, `guest_candidate_rejected`.

- [ ] **Step 1: Write the failing tests**

```ts
async function candidateFixture() {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: proposer } = await createMember(testDb, { name: 'Ana' })
  await savePushSubscription(testDb, {
    memberId: proposer.id, endpoint: `https://push/${proposer.id}`, p256dh: 'k', auth: 'a',
  })
  const proposed = await proposeGuestCandidate(testDb, {
    proposerMemberId: proposer.id, matchId: match.id, name: 'Dani',
    now: new Date('2027-03-26T06:00:00Z'),
  })
  if (!proposed.ok) throw new Error(proposed.code)
  return { candidate: proposed.value, proposer }
}

it('sends one decision push per outcome and dedupes retries', async () => {
  const { candidate, proposer } = await candidateFixture()
  const transport = transportOk()

  expect(await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: 'confirmed', transport, now })).toBe(true)
  expect(await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: 'confirmed', transport, now })).toBe(false)
  expect(transport).toHaveBeenCalledTimes(1)
  expect(await testDb.select().from(notificationLog)).toMatchObject([
    { memberId: proposer.id, eventKey: `guest_candidate:${candidate.id}:approved` },
  ])
})

it('uses the queued and rejected event keys', async () => {
  const { candidate } = await candidateFixture()
  const transport = transportOk()
  await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: 'queued', transport, now })
  await notifyGuestCandidateDecision(testDb, { candidate, entryStatus: null, transport, now })
  expect((await testDb.select().from(notificationLog)).map(r => r.eventKey)).toEqual([
    `guest_candidate:${candidate.id}:queued`,
    `guest_candidate:${candidate.id}:rejected`,
  ])
})

it('builds the approved copy with the guest name and date', () => {
  expect(buildNotification('guest_candidate_approved', 'en', {
    name: 'Dani', matchDate: '2027-03-30', url: '/',
  })).toEqual({ title: 'Guest approved', body: 'Dani was approved for the match on 2027-03-30.', url: '/' })
})
```

Add `proposeGuestCandidate` to the imports in `tests/domain/notifications.test.ts`. The existing `subscribedMember`, `transportOk`, `createMatchForDate`, `createMember` and `savePushSubscription` helpers stay as they are.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/notifications.test.ts`
Expected: FAIL — `notifyGuestCandidateDecision` is not exported; copy key missing; the category is not assignable.

- [ ] **Step 3: Add the category, copy and notification**

Add `'guest_candidate'` to `notificationCategoryEnum` in `src/db/schema.ts`, then run `npm run db:generate` and keep the generated migration with this task.

Add to `src/lib/notificationCopy.ts`:

```ts
guest_candidate_approved: {
  he: { title: 'האורח אושר', body: '{{name}} אושר למשחק ב־{{date}}.' },
  en: { title: 'Guest approved', body: '{{name}} was approved for the match on {{date}}.' },
  es: { title: 'Invitado aprobado', body: '{{name}} fue aprobado para el partido del {{date}}.' },
},
guest_candidate_queued: {
  he: { title: 'האורח אושר — רשימת המתנה', body: '{{name}} אושר למשחק ב־{{date}} והצטרף לרשימת ההמתנה.' },
  en: { title: 'Guest approved — waiting list', body: '{{name}} was approved for the match on {{date}} and joined the waiting list.' },
  es: { title: 'Invitado aprobado — lista de espera', body: '{{name}} fue aprobado para el partido del {{date}} y entró a la lista de espera.' },
},
guest_candidate_rejected: {
  he: { title: 'האורח לא אושר', body: '{{name}} לא אושר למשחק ב־{{date}}.' },
  en: { title: 'Guest not approved', body: '{{name}} was not approved for the match on {{date}}.' },
  es: { title: 'Invitado no aprobado', body: '{{name}} no fue aprobado para el partido del {{date}}.' },
},
```

Reword `guest_phase` to announce approvals:

```ts
he: { title: 'אפשר לאשר אורחים', body: 'מנהלים יכולים לאשר מועמדים לאורחים למשחק ב־{{date}}.' },
en: { title: 'Guest approvals are open', body: 'Admins can now approve guest candidates for the match on {{date}}.' },
es: { title: 'Ya se pueden aprobar invitados', body: 'Los admins ya pueden aprobar candidatos a invitado para el partido del {{date}}.' },
```

In `src/domain/notifications.ts`:

- Add `guest_candidate: true` to `CATEGORY_DEFAULTS`.
- Implement `notifyGuestCandidateDecision(db, { candidate, entryStatus, transport, now })`:
  - outcome `rejected` when `entryStatus === null`, `queued` when `'queued'`, else `approved`.
  - read the proposer's `users.locale` and the match date via `matches.matchDate`; return `false` if either is missing.
  - `eventKey = guest_candidate:${candidate.id}:${outcome}`.
  - `buildNotification('guest_candidate_' + outcome, locale, { name: candidate.guestName, matchDate, url: '/' })`.
  - category `'guest_candidate'`; return the `sendMemberNotification` result.

Add `notifications.categories.guest_candidate` in all three message files:
`"Guest candidate decisions"` / `"Decisiones sobre invitados"` / `"החלטות על אורחים"`.
Also reword `notifications.categories.guest_phase` from "Guest sign-ups open" to
"Guest approvals open" (and the matching Hebrew/Spanish labels) to match the new push.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/notifications.test.ts tests/domain/prefs.test.ts`
Expected: PASS. If a scheduled-notification test asserts the old `guest_phase` body, update that assertion to the new copy.

- [ ] **Step 5: Commit**

```bash
git add src/db/schema.ts src/lib/notificationCopy.ts src/domain/notifications.ts messages tests/domain/notifications.test.ts drizzle
git commit -m "feat: push guest candidate decisions"
```

---

### Task 5: Server actions for propose, withdraw, approve and reject

**Files:**
- Create: `src/app/actions/guestCandidates.ts`
- Create: `tests/domain/guestCandidateActions.test.ts`

**Interfaces:**
- Consumes: Task 2/3 domain functions; Task 4 notification; `requireMember`, `requireAdmin`, `advanceMatch`, `toActionResult`.
- Produces:
  - `proposeGuestCandidateAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult>`
  - `withdrawGuestCandidateAction(...)`
  - `approveGuestCandidateAction(...)`
  - `rejectGuestCandidateAction(...)`

- [ ] **Step 1: Write the failing action tests**

```ts
import { beforeEach, expect, it, vi } from 'vitest'
import { revalidatePath } from 'next/cache'
import {
  approveGuestCandidateAction, proposeGuestCandidateAction,
  rejectGuestCandidateAction, withdrawGuestCandidateAction,
} from '@/app/actions/guestCandidates'
import { guestCandidates } from '@/db/schema'
import { createMatchForDate } from '@/domain/matches'
import { createMember } from '@/domain/members'
import { savePushSubscription } from '@/domain/notifications'
import { requireAdmin, requireMember } from '@/lib/auth'
import { defaultTransport } from '@/lib/push'
import { resetDb, testDb } from '../db'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/auth', () => ({ requireMember: vi.fn(), requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
vi.mock('@/lib/push', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/push')>()
  return { ...actual, defaultTransport: vi.fn().mockResolvedValue({ statusCode: 201 }) }
})

const signupOpen = new Date('2027-03-26T06:00:00Z')
const guestOpen = new Date('2027-03-29T11:00:00Z')
beforeEach(async () => { vi.clearAllMocks(); await resetDb() })

function form(matchId: number, fields: Record<string, string> = {}) {
  const data = new FormData()
  data.set('matchId', String(matchId))
  for (const [key, value] of Object.entries(fields)) data.set(key, value)
  return data
}

it('proposes for the signed-in member and revalidates home', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(signupOpen)
    expect(await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' })))
      .toEqual({ ok: true })
    expect((await testDb.select().from(guestCandidates))[0])
      .toMatchObject({ proposerMemberId: member.id, guestName: 'Dani', status: 'pending' })
    expect(revalidatePath).toHaveBeenCalledExactlyOnceWith('/')
  } finally {
    vi.useRealTimers()
  }
})

it('does not revalidate a rejected proposal or a mismatched candidate', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member } = await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireMember).mockResolvedValue(member)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2027-03-26T05:59:00Z'))
    expect(await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' })))
      .toEqual({ ok: false, code: 'NOT_OPEN' })
    expect(await withdrawGuestCandidateAction(null, form(match.id, { candidateId: '999' })))
      .toEqual({ ok: false, code: 'NOT_FOUND' })
    expect(revalidatePath).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('approves as an admin, notifies and revalidates the match', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: boss } = await createMember(testDb, { name: 'Boss', role: 'admin' })
  await savePushSubscription(testDb, {
    memberId: ana.id, endpoint: 'https://push/ana', p256dh: 'k', auth: 'a',
  })
  vi.mocked(requireMember).mockResolvedValue(ana)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(signupOpen)
    await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' }))
    const [candidate] = await testDb.select().from(guestCandidates)
    vi.mocked(requireAdmin).mockResolvedValue(boss)
    vi.setSystemTime(guestOpen)
    expect(await approveGuestCandidateAction(null, form(match.id, { candidateId: String(candidate.id) })))
      .toEqual({ ok: true })
    expect(defaultTransport).toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith('/')
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
  } finally {
    vi.useRealTimers()
  }
})
```

```ts
it('withdraws as the owner and rejects before the guest phase', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: boss } = await createMember(testDb, { name: 'Boss', role: 'admin' })
  vi.mocked(requireMember).mockResolvedValue(ana)
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(signupOpen)
    await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Dani' }))
    const [first] = await testDb.select().from(guestCandidates)
    expect(await withdrawGuestCandidateAction(null, form(match.id, { candidateId: String(first.id) })))
      .toEqual({ ok: true })
    expect(revalidatePath).toHaveBeenCalledWith('/')

    await proposeGuestCandidateAction(null, form(match.id, { guestName: 'Eli' }))
    const [, second] = await testDb.select().from(guestCandidates)
    vi.mocked(requireAdmin).mockResolvedValue(boss)
    expect(await rejectGuestCandidateAction(null, form(match.id, { candidateId: String(second.id) })))
      .toEqual({ ok: true })
    expect(revalidatePath).toHaveBeenCalledWith(`/admin/matches/${match.id}`)
  } finally {
    vi.useRealTimers()
  }
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/guestCandidateActions.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the actions**

Mirror `src/app/actions/match.ts`:

- `positiveId` and `stringField` helpers as used in `admin.ts`.
- For withdraw/approve/reject, verify `(candidateId, matchId)` with a select on `guestCandidates` before `advanceMatch`, and return `NOT_FOUND` when absent.
- Call `advanceMatch(db, matchId, now)` before every mutation.
- Revalidate `/` on any success; admin actions also revalidate `/admin` and `/admin/matches/{matchId}`.
- After approve/reject success, wrap `notifyGuestCandidateDecision` in `try/catch` with `console.error('guest candidate push failed', error)`.
- Use `requireMember` for propose/withdraw and `requireAdmin` for approve/reject.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/guestCandidateActions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/guestCandidates.ts tests/domain/guestCandidateActions.test.ts
git commit -m "feat: add guest candidate actions"
```

---

### Task 6: Member candidate UI and removal of direct guest add

**Files:**
- Create: `src/components/GuestCandidates.tsx`
- Modify: `src/components/MatchActionForm.tsx` (add `proposeCandidate`/`withdrawCandidate`, remove `addGuest`)
- Modify: `src/app/page.tsx` (render the card, query own candidates, drop `GuestForm`)
- Delete: `src/components/GuestForm.tsx`
- Modify: `src/domain/entries.ts` (remove `addGuest`)
- Modify: `src/app/actions/match.ts` (remove `addGuestAction`)
- Modify: `tests/domain/entries.test.ts` (remove add-guest tests; create the remove-guest fixture directly)
- Modify: `tests/domain/matchActions.test.ts` (drop unused `addGuest` import)
- Modify: `tests/domain/homePage.test.tsx`
- Modify: `tests/unit/guestCopy.test.ts`
- Modify: `messages/{he,en,es}.json`

**Interfaces:**
- Consumes: `listMyGuestCandidates`, `GuestCandidateView`, the new actions.
- Produces: `<GuestCandidates matchId candidates canPropose withdrawable />`; `MatchActionForm` accepts `intent: 'proposeCandidate' | 'withdrawCandidate'` and `candidateId`.

- [ ] **Step 1: Write the failing home-page tests**

```ts
it('shows the candidate card from signup open with only the viewer’s candidates', async () => {
  const { match, viewer } = await scenario()
  const { member: other } = await createMember(testDb, { name: 'Other' })
  await testDb.insert(guestCandidates).values([
    { matchId: match.id, proposerMemberId: viewer.id, guestName: 'My Guest' },
    { matchId: match.id, proposerMemberId: other.id, guestName: 'Other Guest' },
  ])

  const html = await render(viewer)
  expect(html).toContain('My Guest')
  expect(html).not.toContain('Other Guest')
  expect(html).toContain('candidates.title')
  expect(intents(html)).toContain('proposeCandidate')
})

it('hides the proposal form after lock but keeps the member’s candidates', async () => {
  const { match, viewer } = await scenario()
  await testDb.insert(guestCandidates).values({
    matchId: match.id, proposerMemberId: viewer.id, guestName: 'My Guest',
  })
  vi.setSystemTime(new Date('2027-03-30T12:00:00Z'))

  const html = await render(viewer)
  expect(html).not.toContain('proposeCandidate')
  expect(html).toContain('My Guest')
  expect(intents(html)).toContain('withdrawCandidate')
})

it('hides the candidate card before signup opens', async () => {
  const { viewer } = await scenario()
  vi.setSystemTime(new Date('2027-03-26T05:00:00Z'))
  expect(await render(viewer)).not.toContain('candidates.title')
})
```

In this test file, `scenario()` and `render()` already exist; import `guestCandidates` from `@/db/schema`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/homePage.test.tsx`
Expected: FAIL — `candidates.title` is not rendered and `proposeCandidate` is absent.

- [ ] **Step 3: Build the member card and remove the direct path**

`src/components/GuestCandidates.tsx` (server component):

- Props: `{ matchId: number; candidates: GuestCandidateView[]; canPropose: boolean; withdrawable: boolean }`.
- Title `match.candidates.title`, hint `match.candidates.hint`.
- When `canPropose`, render `<MatchActionForm intent="proposeCandidate" matchId={matchId} />`.
- List own candidates in arrival order with `<bdi>{guestName}</bdi>` and a status label:
  - `pending` → `match.candidates.status.pending`
  - `approved` + `entryStatus === 'confirmed'` → `match.candidates.status.onRoster`
  - `approved` + `entryStatus === 'queued'` → `match.candidates.status.onWaitlist`
  - other `approved` → `match.candidates.status.approved`
  - `rejected` / `withdrawn` → matching key
- Pending rows show `<MatchActionForm intent="withdrawCandidate" matchId={matchId} candidateId={id} />` when `withdrawable`.
- Empty state `match.candidates.empty`.

`MatchActionForm.tsx`:

- Add `candidateId?: number` to props and a hidden input when present.
- Add `proposeCandidate` and `withdrawCandidate` to `actions` and `labels`.
- `proposeCandidate` renders the same name field as the old `addGuest` (label `match.candidates.name`, placeholder `match.candidates.namePlaceholder`, `name="guestName"`, maxLength 120).
- Treat `withdrawCandidate` as danger.
- Delete the `addGuest` intent and its field branch.

`src/app/page.tsx`:

```ts
const showCandidates = now >= match.signupOpensAt
  && match.status !== 'played' && match.status !== 'cancelled'
const candidates = showCandidates
  ? await listMyGuestCandidates(db, { matchId: match.id, memberId: member.id })
  : []
```

Render `GuestCandidates` where `GuestForm` was:

```tsx
{showCandidates && (
  <GuestCandidates
    matchId={match.id}
    candidates={candidates}
    canPropose={match.status === 'scheduled' && now < match.lockAt}
    withdrawable={match.status !== 'played' && match.status !== 'cancelled'}
  />
)}
```

Remove `GuestForm` import/usage, `GuestForm.tsx`, `addGuest` from `src/domain/entries.ts`, and `addGuestAction` from `src/app/actions/match.ts`.

Update `tests/domain/entries.test.ts`:

- Delete the add-guest tests.
- Rewrite the host-removal test to insert the guest directly:
  `await testDb.insert(entries).values({ matchId: match.id, hostMemberId: made[0].id, guestName: 'Dani', kind: 'guest', status: 'confirmed' })`.
- Delete the reserved-spot assertion that uses `addGuest`; keep the offered-entry assertions.

Update `tests/unit/guestCopy.test.ts` to assert the new keys exist in all three locales:
`match.candidates.title`, `match.candidates.hint`, `match.candidates.name`, `match.candidates.namePlaceholder`, `match.candidates.propose`, `match.candidates.withdraw`, `match.candidates.empty`, `match.candidates.status.pending`, `match.candidates.status.onRoster`, `match.candidates.status.onWaitlist`, `match.candidates.status.rejected`, `match.candidates.status.withdrawn`.

Add `match.candidates.*` copy in all three locales. Remove old keys (`match.addGuest`, `match.guestName`, `match.guestNamePlaceholder`, `match.guestWaitlistHint`) after grepping that nothing references them; keep `match.guest`, `match.guestOf`, `match.guests`, `match.removeGuest`.

- [ ] **Step 4: Run the affected tests**

Run: `npx vitest run tests/domain/homePage.test.tsx tests/domain/entries.test.ts tests/domain/matchActions.test.ts tests/unit/guestCopy.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/GuestCandidates.tsx src/components/MatchActionForm.tsx src/app/page.tsx src/domain/entries.ts src/app/actions/match.ts tests messages
git rm src/components/GuestForm.tsx
git commit -m "feat: replace direct guest add with candidate proposals"
```

---

### Task 7: Admin candidate UI

**Files:**
- Create: `src/components/AdminGuestCandidates.tsx`
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `messages/{he,en,es}.json`
- Create: `tests/domain/adminGuestCandidates.test.tsx`
- Modify: `tests/domain/adminMatchPage.test.tsx`

**Interfaces:**
- Consumes: `listGuestCandidates`, `GuestCandidateView`, `formatMatchDate`, the admin actions.
- Produces: `<AdminGuestCandidates matchId rows approvalsOpen approvalsOpenAt locked spotsLeft finished />` where a row is `{ id, guestName, proposerName, proposedAt, status, entryStatus, decidedAt }`.

- [ ] **Step 1: Write the failing tests**

Component test:

```tsx
import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { expect, it, vi } from 'vitest'

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { useTranslations: () => t }
})
vi.mock('@/app/actions/guestCandidates', () => ({
  approveGuestCandidateAction: vi.fn(),
  rejectGuestCandidateAction: vi.fn(),
}))

import AdminGuestCandidates from '@/components/AdminGuestCandidates'

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

const row = {
  id: 1, guestName: 'Dani', proposerName: 'Ana', proposedAt: 'Fri 09:00',
  status: 'pending' as const, entryStatus: null, decidedAt: null,
}

it('disables approval before the guest phase and explains a full roster', async () => {
  const early = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen={false} approvalsOpenAt="Mon 14:00"
      locked={false} spotsLeft={3} finished={false}
    />,
  )
  expect(early).toContain('admin.match.candidates.approvalsOpen')
  expect(early).toMatch(/disabled/)

  const full = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen approvalsOpenAt="Mon 14:00"
      locked={false} spotsLeft={0} finished={false}
    />,
  )
  expect(full).toContain('admin.match.candidates.waitlistHint')
})

it('requires a reason after lock', async () => {
  const late = await renderHtml(
    <AdminGuestCandidates
      matchId={1} rows={[row]} approvalsOpen approvalsOpenAt="Mon 14:00"
      locked spotsLeft={0} finished={false}
    />,
  )
  expect(late).toContain('admin.match.candidates.reason')
})
```

Page test additions (add `guestCandidates` to the schema import):

```ts
let candidateProps: Record<string, unknown> | null = null
vi.doMock('@/components/AdminGuestCandidates', () => ({
  default: (props: Record<string, unknown>) => { candidateProps = props; return null },
}))

it('passes every candidate and gates decisions by phase', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  const { member: ana } = await createMember(testDb, { name: 'Ana' })
  const { member: ben } = await createMember(testDb, { name: 'Ben' })
  await testDb.insert(guestCandidates).values([
    { matchId: match.id, proposerMemberId: ana.id, guestName: 'Dani' },
    { matchId: match.id, proposerMemberId: ben.id, guestName: 'Eli' },
  ])
  vi.mocked(requireAdmin).mockResolvedValue(admin)
  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  const renderPage = async () => renderHtml(await AdminMatchPage({
    params: Promise.resolve({ id: String(match.id) }),
  }))

  vi.setSystemTime(open)
  await renderPage()
  expect(candidateProps).toMatchObject({ approvalsOpen: false, locked: false })
  expect((candidateProps?.rows as { guestName: string }[]).map(r => r.guestName))
    .toEqual(['Dani', 'Eli'])

  vi.setSystemTime(new Date('2027-03-29T11:00:00Z'))
  await renderPage()
  expect(candidateProps).toMatchObject({ approvalsOpen: true, locked: false })

  vi.setSystemTime(new Date('2027-03-30T12:00:00Z'))
  await renderPage()
  expect(candidateProps).toMatchObject({ locked: true })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/domain/adminGuestCandidates.test.tsx tests/domain/adminMatchPage.test.tsx`
Expected: FAIL — component and props missing.

- [ ] **Step 3: Implement the admin card and page wiring**

`AdminGuestCandidates.tsx` (`'use client'`):

- Cards/rows with guest name `<bdi>`, proposer, `proposedAt`, status `Badge`.
- Pending rows render two forms using `useActionState`:
  - Approve: hidden `matchId`, `candidateId`, plus `reason` input required when `locked`; submit disabled when `!approvalsOpen || finished`.
  - Reject: hidden ids; disabled when `finished`.
- Show `admin.match.candidates.approvalsOpen` with `approvalsOpenAt` when approvals are not open.
- Show `admin.match.candidates.waitlistHint` when `spotsLeft === 0 && !locked`.
- Decided rows are read-only; empty state `admin.match.candidates.empty`.
- Use `ActionError` pattern from the other admin forms.

Admin page:

- Add `listGuestCandidates(db, current.id)` to the `Promise.all`.
- Map rows with `proposedAt: formatMatchDate(candidate.createdAt, locale)` and `decidedAt` formatted when present.
- Render the card after `AdminRoster` when `candidates.length > 0 || (now >= current.signupOpensAt && !finished)`.
- Pass `approvalsOpen={now >= current.guestPhaseAt}`,
  `approvalsOpenAt={formatMatchDate(current.guestPhaseAt, locale)}`,
  `locked={current.status === 'locked' || now >= current.lockAt}`, `spotsLeft`,
  `finished`.

Add `admin.match.candidates.*` copy in all three locales: title, empty, proposer, proposedAt, approve, reject, reason, approvalsOpen, waitlistHint, status pending/approved/rejected/withdrawn.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/adminGuestCandidates.test.tsx tests/domain/adminMatchPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/AdminGuestCandidates.tsx src/app/admin/matches/[id]/page.tsx messages tests/domain/adminGuestCandidates.test.tsx tests/domain/adminMatchPage.test.tsx
git commit -m "feat: add admin guest candidate controls"
```

---

### Task 8: Design doc updates and full verification

**Files:**
- Modify: `docs/superpowers/specs/2026-11-18-weekly-football-manager-design.md`
- Modify: `docs/superpowers/specs/2026-12-01-guest-candidates-design.md` only if implementation revealed a mismatch

- [ ] **Step 1: Update the base design**

- Weekly cycle: Monday 14:00 now opens **guest candidate approvals**, not direct guest adds.
- Signup rules: replace the direct guest-add bullets with the candidate flow (propose from signup open, private per member, admin approve/reject, queue when full, post-lock override with reason, no automatic entry).
- Notifications: add the `guest_candidate` category and reword the `guest_phase` push.
- Data model: add `guest_candidates`.
- Calls made: add the decisions from the candidate design doc.

- [ ] **Step 2: Run the full checks**

Run: `npx tsc --noEmit`
Expected: no output.

Run: `npm run lint`
Expected: no errors.

Run: `npm test`
Expected: all suites pass.

- [ ] **Step 3: Commit**

```bash
git add docs/superpowers/specs
git commit -m "docs: record the guest candidate flow"
```
