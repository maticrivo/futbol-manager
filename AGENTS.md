<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Repo guide

Single Next.js app (App Router, React 19, strict TS), Postgres 17 + Drizzle, Auth.js v5 (database sessions), next-intl, Tailwind v4, Vitest. No workspaces or packages.

## Verify

- `npx tsc --noEmit` — there is no `typecheck` script.
- `npm run lint` — bare `eslint` with the flat config, not `next lint`.
- `npm test` — `vitest run`, serial; add a path for one file: `npx vitest run tests/domain/bag.test.ts`.

## Tests need Postgres first

- Start `docker compose up -d db` before **any** test run, including `tests/unit/*`. `tests/global-setup.ts` drops the `public` and `drizzle` schemas on `TEST_DATABASE_URL` and replays every migration, so tests fail without it.
- Tests load `.env.test` (gitignored; copy the relevant keys from `.env.example`). `TEST_DATABASE_URL` must point at a disposable DB — the setup is destructive.
- Tests share one database and `resetDb()` truncates between tests. Add every new table to the `tables` array in `tests/db.ts` or rows leak across files.
- Page tests render with `react-dom/static` `prerender` and mock `next-intl`, `next/navigation`, `@/lib/auth` and `getDb`; there is no jsdom or Testing Library.
- `scripts/seed.ts` and `scripts/check-db.ts` load **only** `.env.local`; Next itself loads `.env`/`.env.local`.

## Database and migrations

- Change `src/db/schema.ts` → `npm run db:generate` → commit both `drizzle/*.sql` and `drizzle/meta/*`. Test setup applies only committed migrations, so an ungenerated schema change silently does not exist in tests.
- `drizzle-kit` loads `.env` only (not `.env.local`) and uses `MIGRATE_DATABASE_URL ?? DATABASE_URL`. Migrations must use the direct/unpooled host; never run DDL through a pooled URL.
- App tables use snake_case columns with camelCase TS keys; the Auth.js tables (`user`, `account`, `session`) keep camelCase columns. `users` **is** the member table — there is no `members` table.

## Architecture and conventions

- `src/domain/` holds DB-backed business rules; `src/lib/` holds pure helpers and integrations (time, push, auth guards); `src/app/actions/*` are server actions; pages are server components.
- Domain functions take `db` (or an `Executor`/`Tx`), receive `now: Date` explicitly, and return `Result<T, CODE>` via `ok`/`err` instead of throwing for expected failures. New codes must be added to `errors.*` in all three message files.
- Mutations run in a transaction and take locks in the established order: match row first, then entries/members. Reuse `lockMatch` / `.for('update')` helpers rather than inventing a locking scheme.
- Actions call `requireMember` / `requireAdmin` / `requireSessionMember`, map results with `toActionResult`, and `revalidatePath`.
- Money is integer agorot. All date and schedule math goes through `src/lib/time.ts` (`TZ = Asia/Jerusalem`, `weekSchedule`); do not parse or format match times ad hoc.
- Copy lives in `messages/{he,en,es}.json` for all three locales; `he` is RTL. Use logical Tailwind utilities (`ms-`/`me-`/`ps-`/`pe-`) — `tests/unit/rtl.test.ts` fails on any `ml-`/`mr-`/`pl-`/`pr-` string inside `src/`.
- Scheduled work must be idempotent: `/api/tick` (Bearer `TICK_SECRET`) and lazy `advanceMatch` on page loads both drive time-based transitions; pushes are claimed by a stable `eventKey` in `notification_logs`. Do not lower the production cron below 10 minutes (Neon free-plan compute budget).

## Design sources

- `docs/superpowers/specs/` (designs) and `docs/superpowers/plans/` (task-by-task plans) record feature intent; read the matching spec before changing behavior.
- `docs/runbook.md` covers Neon/Vercel/cron setup, but its claim that `drizzle-kit` does not load env files is stale for the installed 0.31 — it does load `.env`.
