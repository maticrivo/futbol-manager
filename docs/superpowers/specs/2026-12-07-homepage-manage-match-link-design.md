# Homepage Manage-Match Link Design

**Date:** 2026-12-07

## Intent

Admins looking at the homepage already see the match everyone is discussing,
but getting to its admin tools takes three clicks: Home → Admin → Match. Add a
contextual shortcut straight from the homepage match card to that match's admin
page.

## Goals

- An admin sees a "Manage match" link on the homepage match card that opens
  `/admin/matches/{upcomingMatchId}`.
- No admin controls appear for regular members.
- When no upcoming match exists, an admin gets a link to `/admin` so they can
  create one.
- Reuse existing copy (`admin.dashboard.manageMatch` and `nav.admin`); no new
  translation keys.

## Non-goals

- Changing the admin dashboard, admin match page, navigation, or any domain
  logic.
- Adding links for past matches, or a general admin shortcut outside the match
  context.

## Approaches

1. **Contextual link in the match card header (chosen).** The link belongs to
   the match actually rendered, needs one new optional prop on `MatchCard`, and
   one early-return link in the homepage empty state. Matches the existing
   admin dashboard affordance and reuses its label.
2. **Floating action button.** More visually prominent, but competes with the
   member answer actions and adds chrome the page does not need.
3. **Extra nav/toolbar entry.** The Admin nav entry already exists; another
   global entry adds noise without pointing at the specific match.

## Design

- `MatchCard` takes a new optional `manageHref?: string | null` prop. When set,
  it renders an outline `Button` (small) with a `next/link` to that href inside
  the existing header badge row, labelled with
  `admin.dashboard.manageMatch`.
- `src/app/page.tsx` computes `manageHref` as
  `/admin/matches/${match.id}` when `member.role === 'admin'`, otherwise null,
  and passes it to `MatchCard`.
- The homepage empty state (no upcoming match) renders a link to `/admin`
  labelled with `nav.admin` when the member is an admin.
- The header row already wraps, so the link sits beside the phase/response
  badges on wide screens and below them on narrow ones.
