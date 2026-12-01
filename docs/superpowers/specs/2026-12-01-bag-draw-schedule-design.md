# Bag draw schedule and manual draw

Date: 2026-12-01
Status: approved (short design)

## Intent

Today the bag draw fires at a hardcoded `kickoff − 1h`, inside a `[kickoff − 1h, kickoff)`
window enforced by `ensureBagDuty` in `src/domain/bag.ts`. Admins want to control when
that happens — a single rule for every week, plus the ability to pin an individual match —
and to trigger the draw on demand instead of waiting for the tick.

## Goals

- Global setting: minutes before kickoff at which the draw runs.
- Per-match override: an absolute draw time that wins over the global rule.
- A one-shot "draw now" button on the admin match page that forces the draw early.

## Non-goals

- Re-drawing an existing assignment (replacing the assignee after a withdrawal).
- Drawing after kickoff. That stays the job of "record who took it".
- Deferring the push: the announcement goes out when the draw happens.
- Changing eligibility, credits or the fairness rules.

## Decisions

1. **Global setting** `bagDrawMinutesBeforeKickoff` (integer, 5–1440, default 60) lives in
   `/admin/settings` next to the 15-minute offer window. Stored in the key/value `settings`
   table, so no migration for it.

2. **Per-match override** is a new nullable `matches.bag_draw_at` (timestamptz). Empty means
   inherit the global rule, so the draw keeps following kickoff when a match moves; a value
   pins the moment. The override may be any time before kickoff — earlier than signups open
   is allowed by the form, but see (3).

3. **Effective draw time** = `max(override ?? kickoff − minutes, match.lockAt)`. The draw never
   runs before the roster locks, because the eligible list would still change afterwards and a
   one-shot draw cannot be corrected automatically. The form and settings hints say this.

4. **Window preserved**: the draw window is `[drawAt, kickoff)`. A tick or page load that first
   sees a match at or after kickoff still fabricates nothing; a match already drawn is never
   re-drawn (unique `bag_duties.match_id`).

5. **Manual draw** (`drawBagDocumentNow`, admin action `drawBagDutyAction`) forces a draw
   regardless of the window:
   - admin only; match must exist, not cancelled, not played;
   - `now < kickoff` else `TOO_LATE`;
   - an existing row returns `ALREADY_DRAWN` and changes nothing;
   - no confirmed members returns `NO_ELIGIBLE_MEMBERS`;
   - writes audit `bag.draw` with the assigned and backup ids;
   - sends the bag push immediately (best effort, same `bag_duty:match:{id}` event key, so the
     next tick does not send a second one). Because the push is sent at draw time, drawing a
     week early announces it early.
   - The pick logic stays in one place: `ensureBagDuty` gains a `force` option (skips the
     window guards, keeps the same eligibility/credits/backup code).

6. **UI**
   - `SettingsForm`: number field `bagDrawMinutesBeforeKickoff` with a hint that it counts back
     from kickoff and never runs before the roster locks.
   - `EditMatchForm`: optional `datetime-local` "Bag draw" field. Empty = global default; the
     hint shows the resolved default time for this match.
   - Match page: the Bag card renders whenever a draw can exist before kickoff
     (`bagDuty !== null` or not finished), shows the scheduled draw time, and shows a primary
     "Draw now" button only while no row exists and `now < kickoff`.

7. **Error codes** added to `errors.*` in all three message files: `TOO_LATE`,
   `ALREADY_DRAWN`, `NO_ELIGIBLE_MEMBERS`.

## Approaches considered

- **Global only** — one setting, no schema change. Rejected: cannot special-case a week.
- **Per-match only** — `bag_draw_at` set at creation. Rejected: the rule would be copied into
  every week and there is no one place to change it.
- **Global default + per-match override** (chosen) — mirrors how venue, cost and kickoff time
  already work, and keeps the weekly default in one place.

## Touch points

- `src/db/schema.ts` + generated migration: `matches.bag_draw_at`.
- `src/domain/settings.ts`: setting key, default, validation.
- `src/domain/matches.ts`: `UpdateMatchPatch.bagDrawAt` (nullable, must be `< kickoffAt`).
- `src/domain/bag.ts`: effective-time helper, `ensureBagDuty(..., { force })`, `drawBagNow`.
- `src/app/actions/admin.ts`: `drawBagDutyAction`.
- `src/app/admin/settings/page.tsx`, `src/app/admin/matches/[id]/page.tsx`,
  `src/components/SettingsForm.tsx`, `src/components/EditMatchForm.tsx`,
  `src/components/BagDutyForm.tsx`.
- `messages/{he,en,es}.json`.
- `tests/domain/bag.test.ts`, `tests/domain/settings.test.ts`, `tests/domain/matches.test.ts`.

## Tests

- Default 60 minutes still draws exactly at `kickoff − 1h` (existing cases unchanged).
- Changing `bagDrawMinutesBeforeKickoff` moves the window; per-match override beats it.
- Override after kickoff is rejected by `updateMatch` (`INVALID_PATCH`); the form can clear it.
- Draw never runs before `lockAt` even when configured earlier.
- Manual draw: admin only; draws before the configured time; `ALREADY_DRAWN` on a second call;
  `TOO_LATE` at kickoff; `NO_ELIGIBLE_MEMBERS` with an empty roster; one audit `bag.draw`;
  the tick does not send a second push after a manual draw.
