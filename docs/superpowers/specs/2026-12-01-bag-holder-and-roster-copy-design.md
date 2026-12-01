# Bag holder, roster icons and roster copy

Date: 2026-12-01
Status: approved (short design)

## Intent

Three small additions around the weekly bag:

1. Once a bag draw is recorded, mark the taker and the backup in the roster.
2. An admin can copy a WhatsApp roster message that also names the taker and the backup.
3. Show, on each match's own page, who currently has the bag — the person responsible for
   bringing it to that match — and include that person in the roster message.

"Currently has the bag" is derived from the existing post-match record the admin already
sets (`bag_duties.actual_member_id`), falling back to the draw (`assigned_member_id`) when
nothing was recorded. No new column and no new confirmation control: the existing "who took
it" select is the confirmation.

## Goals

- Backpack icon on the taker and a muted backpack + "backup" label on the backup, in both the
  member roster and the admin roster.
- A `roster` group-message builder (he/en/es) and a copy card on the admin match page.
- A holder line on the match page for members and admins, plus a holder line in the roster
  message.

## Non-goals

- No stored "current holder" state, no bag location/inventory tracking.
- No holder display on the admin dashboard match list (only each match's own page).
- No change to draw eligibility, fairness, notification copy or the draw schedule.
- Guests are never taker or backup.

## Decisions

1. **Taker identity** = `actual ?? assigned`, matching the rest of the app. Before kickoff it
   is the draw; after the admin records, it is the record.

2. **Holder rule.** For match `M`, the holder is the taker of the most recent non-cancelled
   match with `kickoff_at < M.kickoff_at` that has a bag duty, skipping rows explicitly
   recorded as "no one" (`recorded_at` set, `actual_member_id` null) because the bag did not
   move that week. A match before the first ever draw has no holder. The current match's own
   draw never counts, so the line answers "who must bring it to this match".

3. **Domain helper** `getBagHolder(db, { before })` in `src/domain/bag.ts`, where `before` is
   the viewing match's kickoff, returning a `BagHolder | null` (`{ memberId, name, nickname }`).
   One query: join `bag_duties` to `matches`, filter `kickoff_at < before`, non-cancelled, keep
   rows with an actual taker or no "no one" record, order by kickoff desc, limit 1. The current
   match and anything later fall outside `kickoff_at < before` by construction.

4. **UI placement.** `getMatchView` gains `bagHolder` so the member page can render it, and
   the admin match page calls the helper directly for its Bag card. The admin roster and
   member roster receive `takerMemberId` / `backupMemberId` (ids only; `null` when no draw).

5. **Icons.** Add `backpack` to `IconName`. In `RosterList` and `AdminRoster`, append next to
   the name of the matching member entry: backpack (primary, label `bag.takerIcon`) for the
   taker, backpack (muted, label `bag.backupIcon`) for the backup. Labels are localized and
   exposed via `title` + `aria-label`. Entry matching is by `entry.memberId`.

6. **Copy builder.** `buildRosterMessage(locale, input)` in `src/lib/copy.ts`, next to
   `buildGroupMessage` and with the same hardcoded he/en/es copy style (headings and labels for
   guest, taker, backup and holder). Input: date, venue, numbered players (`{ name, guest? }`),
   optional taker/backup/holder names and URL. The UI labels for the copy card itself live in
   `messages/{he,en,es}.json` under `admin.match.copy`.

7. **Admin card** on `/admin/matches/[id]`, beside the existing signup copy card, shows the
   roster text in a `<pre>` plus the existing `CopyMessage` button. It renders whenever the
   match is not cancelled, using the current confirmed roster.

## Approaches considered

- **Store a holder row/column** — rejected: duplicates facts the duty rows already hold and
  needs migration plus a way to keep it consistent with corrections.
- **Recompute from the previous match only** — rejected: a cancelled or "no one" week would
  silently blank the holder even though the bag is still with someone.
- **Walk back to the last real taker** (chosen) — derived, self-correcting when an admin fixes
  a record, and it answers the actual question.

## Touch points

- `src/domain/bag.ts`: `getBagHolder`.
- `src/domain/matchView.ts`: `bagHolder` on `MatchView`.
- `src/lib/copy.ts`: roster builder.
- `src/lib/bag-duty.ts`: `bagRoleOf` member-id → role helper for the icons.
- `src/components/ui/icons.tsx`: `backpack`.
- `src/components/RosterList.tsx`, `src/components/AdminRoster.tsx`: icons.
- `src/components/BagDutyPanel.tsx`: holder line for members.
- `src/app/page.tsx`, `src/app/admin/matches/[id]/page.tsx`: data passing, copy card, holder.
- `messages/{he,en,es}.json`: icon labels, holder line, roster copy strings.
- `tests/domain/bag.test.ts` (or `bag-holder.test.ts`), `tests/unit/copy.test.ts` if present.

## Tests

- Holder: `actual` beats `assigned`; unrecorded row falls back to `assigned`; cancelled match
  skipped; explicitly recorded "no one" skipped and the older taker wins; no earlier duty →
  `null`; the current match's own duty never used.
- Copy: heading/date/venue, numbered names, guest suffix, bag lines omitted when no draw,
  holder line omitted when none, all three locales.
- Roster: taker and backup marked by member id; guest rows never marked.
