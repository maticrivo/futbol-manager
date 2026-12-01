# 15-minute offer window, immediate offer push, and expiry reminder

## Intent

When a confirmed spot frees up, the person at the head of the waiting list should hear about it right away, get a shorter 15-minute window to claim it, and get one reminder near the deadline instead of finding out on the next scheduler tick.

## Goals

- A freed spot is offered with a 15-minute window by default.
- The offer push goes out immediately after the action that freed the spot commits.
- One reminder push goes out on the last scheduler tick before the offer expires.
- Guests keep the existing behaviour: the host is the recipient and claims on the guest's behalf.
- Existing notification preferences still apply; no new preference category is introduced.

## Non-goals

- Lowering the 10-minute scheduler cadence.
- Offering spots when an admin raises capacity; that path does not call `offerNext` today and is unchanged.
- A separate notification preference for reminders; the reminder reuses `queue_offer`.
- Changing what happens when an offer expires (it still passes to the next person in line).

## Constraints

- `/api/tick` runs every 10 minutes in production; the runbook forbids going below that.
- `offerNext` creates offers inside the caller's transaction. Push delivery must happen after that transaction commits.
- `notification_logs` has a unique `(event_key, member_id)` key and only records `sent_at`; there is no scheduled-notification table. Time-based pushes are derived in `processDueNotifications`.
- Domain functions receive `now` and a transport; they do not import the default transport. Server actions own the transport.
- Copy lives in `src/lib/notificationCopy.ts` for `he`, `en`, and `es`.

## Approaches considered

1. **Post-commit push from the action (chosen).** After a spot-freeing action succeeds, scan the live offers for that match and send any that have no log row yet. The reminder is derived from `offerExpiresAt` in `processDueNotifications`.
   - Simple, uses the existing idempotent event key, no schema change, and the tick still covers offers created by `expireOffers` or a lost request.
2. **Trigger `processDueNotifications` from every action.** Rejected: it also sends unrelated due pushes (signup open, lock reminder, bills) on a member's request, and scans every match.
3. **Store a reminder row with a due time.** Rejected: `notification_logs` has no due-time column, and adding one is a schema change for a single derived reminder.

## Decisions

### Offer window

- `DEFAULT_SETTINGS.queueWindowMinutes` changes from `30` to `15`.
- A hand-written data migration updates the stored setting only when its value is exactly `30`, so a deliberately customised value is preserved. The setting stays admin-editable.
- New installs seeded from `DEFAULT_SETTINGS` get 15 automatically.

### Immediate offer push

- Add `notifyLiveOffers(db, matchId, now, transport)` to `src/domain/notifications.ts`. It selects `offered` entries for the match with `offerExpiresAt > now`, joins the match, and calls `notifyOffer` for each. Existing event keys (`queue_offer:<entry>:<offeredAt>`) make it idempotent.
- Call it after a successful mutation in the server actions that can free a spot:
  - `withdrawAction`, `declineAction`, `removeGuestAction` in `src/app/actions/match.ts` (a flag on the shared `run` helper, or explicit calls per action).
  - `adminRemoveEntryAction` in `src/app/actions/admin.ts`.
- The push is awaited in the request. A failed send must not fail the action; log and continue, matching the tick's best-effort behaviour.
- The tick's existing live-offer loop remains the fallback for any offer whose immediate send was missed (e.g. a crash after commit).

### Expiry reminder

- In `processDueNotifications`, after the existing live-offer sends, select live `offered` entries whose `offerExpiresAt` is within 10 minutes of `now` and send one reminder each.
- Ten minutes equals the scheduler cadence, so the selection is the last tick strictly before expiry. Any earlier tick is more than 10 minutes away; the tick at or after expiry has already expired the offer.
- The reminder uses category `queue_offer` (so the existing preference applies) with event key `queue_offer_reminder:<entry>:<offeredAt>`. It sends at most once per offer and only while the offer is still `offered`.
- Copy: add a `queue_offer_reminder` entry to `notificationCopy` for all three locales. `buildNotification` accepts any copy key, not only notification categories.

## What is left to the builder

- Exact helper shape in `notifications.ts` (shared sender for offer and reminder, or two small functions).
- Whether the match-action helper takes an option or the three actions call the notify helper directly.
- Migration file name and journal entry.
- Test fixtures for the immediate send and the reminder window.
