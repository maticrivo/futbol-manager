# WhatsApp copy language selector — Design

**Date:** 2026-12-01
**Status:** Approved

## Intent

The admin pages show WhatsApp-ready messages for sign-up, roster and the
monthly bill. Each is rendered once in the signed-in user's app locale. An
admin who writes to a mixed-language group needs the same message in another
language without changing their whole UI.

Add a small language selector to each copy card. The message preview and the
Copy button use the selected language. The selector starts on the user's
chosen app locale every time the page loads; it does not persist.

## Approach

Precompute the message in all three languages on the server and switch
client-side. A new `LocalizedCopyMessage` client component holds the selected
language, renders the preview and selector, and reuses the existing
`CopyMessage` button for the selected text.

Rejected alternatives:

- A server action or route per language change: latency and failure states for
  a string swap.
- Rendering three previews and hiding two: duplicates DOM and copy state.

## Design

- `CopyLocale = 'en' | 'he' | 'es'` and `copyVariants(build)` live in
  `src/lib/copy.ts`. `copyVariants` returns a record with one message per
  locale.
- `LocalizedCopyMessage` (`src/components/LocalizedCopyMessage.tsx`):
  - Props: `variants: Record<CopyLocale, string>`, `defaultLocale: string`,
    `label: string`.
  - A compact `English | עברית | Español` button group with `aria-pressed`.
  - Defaults to the normalized app locale (`he`/`es`/`en`).
  - Renders the selected variant in the same `<pre>` styling currently used,
    with `dir="rtl"` for Hebrew and `dir="ltr"` otherwise.
  - Renders `CopyMessage` with the selected text and the passed label.
  - The choice resets on every page load. No localStorage or profile field.
- Match page: build sign-up and roster variants, formatting the kickoff date
  with `formatMatchDate` per language.
- Money page: build the bill variants; the month string is already
  language-neutral.
- `messages/{he,en,es}.json` gain `copy.language` for the selector's
  accessible label. The button names stay in their native language.
- `CopyMessage` itself is unchanged.

## Non-goals

- Changing the app UI language from the copy selector.
- Persisting the copy language.
- Adding a fourth language or changing existing message copy.

## Calls made (partner may veto)

- The selector appears on all three copy cards.
- Language names are native (`English`, `עברית`, `Español`), not translated.
- The selector is ephemeral; every load starts at the app locale.
- The existing `CopyMessage` remains the copy button.

## Tests and verification

- Unit test `copyVariants` returns all three locales.
- Component test renders the default variant, the three language buttons, and
  the RTL direction for Hebrew.
- Admin match page test captures the variants passed for sign-up and roster and
  asserts all three languages are present with the expected localized dates.
- Money page test captures the bill variants and asserts all three languages.
- `npx tsc --noEmit`, `npm run lint`, `npm test`.
