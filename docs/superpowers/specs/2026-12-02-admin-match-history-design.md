# Admin match history — design

2026-12-02

## Intent

Admins record attendance and guest payments after a match (see the weekly
cycle in the original design: "Tuesday evening — match; admin marks
attendance and guest payments afterwards"). The match page already has the
guest payment form, but the admin dashboard lists only upcoming matches.
Once a match drops off that list there is no link to it, so a guest payment
can no longer be recorded from the UI.

This adds a full archive of past matches that links back to the existing
match page. Payment logic and forms do not change.

## Goals

- An admin can reach any past match from the UI and use the existing guest
  payment form on it.
- The archive is reachable from the admin navigation.
- Each past match row shows its date, venue, status and a link to the match.

## Non-goals

- No change to guest payment, refund or billing logic.
- No "unpaid guests" badge or payment totals on the archive; admit it does
  not have a reliable paid/unpaid state, and the match page already shows
  the payments per guest. Possible follow-up.
- No pagination. Matches are weekly, and the whole archive is rendered on
  one page; revisit if the list grows unwieldy.

## Approaches

1. **Recent matches on the dashboard** — add a "Previous matches" card with
   the last ~8 played matches. Smallest change, but rejected because the
   partner wants the full history reachable, not just recent weeks.
2. **Full archive page at `/admin/matches` with a nav link** — chosen. Any
   past match stays reachable, including ones where a payment was missed
   weeks later.
3. **History tab on the money page** — rejected. Guest payments are
   per-match, and the money page is member balances per billing month;
   mixing the two would make both harder to use.

## Design

- **Domain** — add `listPastMatches(db, now)` to `src/domain/matches.ts`.
  Query matches where `status = 'played' OR kickoffAt < now - 6h`, ordered
  by `kickoff_at` descending. The 6h cutoff matches `listUpcomingMatches`,
  so upcoming and past lists do not overlap. The `played` clause is needed
  because `advanceMatch` marks a match played 3h after kickoff, which is
  before it leaves the upcoming list; without it the match would briefly be
  in neither list.
- **Page** — new `src/app/admin/matches/page.tsx`, a server component.
  `requireAdmin`, load matches, locale and translations. One `Card` holding
  compact rows: formatted date (`formatMatchDate`), venue wrapped in `bdi`,
  a phase `Badge` (`phaseAt`, using existing `match.phase.*` copy), and a
  "Manage match" button linking to `/admin/matches/[id]`. `EmptyState` when
  there are no past matches.
- **Navigation** — add a "Matches" item to `AdminNav` pointing at
  `/admin/matches`. The existing `startsWith` check also highlights it while
  on an individual match page.
- **Copy** — add `admin.nav.matches`, `admin.matches.title` and
  `admin.matches.empty` to `messages/{he,en,es}.json`; reuse
  `admin.dashboard.manageMatch` for the row action.
- **Tests** — add domain coverage in `tests/domain/matches.test.ts` for the
  boundaries (played match inside the 6h window is included, old locked match
  included, upcoming match excluded, newest first). Add a page test modeled
  on `tests/domain/adminMatchPage.test.tsx`.

## Constraints

- No schema or migration changes.
- New copy in all three locales; Hebrew is RTL.
- Logical Tailwind utilities only (`ms-`/`me-`/…).
- Match page and its guest payment form stay as they are.

## Left to the builder

- Exact row layout (compact list vs. stacked cards) using the existing
  `Card`, `Button`, `Badge` and `EmptyState` components.
- Whether to group rows by month; not required.
