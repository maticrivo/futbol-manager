# WhatsApp Copy Language Selector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins preview and copy the sign-up, roster and bill WhatsApp messages in English, Hebrew or Spanish, defaulting to their chosen app locale.

**Architecture:** Server pages precompute all three message variants with `copyVariants`; a new `LocalizedCopyMessage` client component switches between them and reuses the existing `CopyMessage` button. No persistence, no request per switch.

**Tech Stack:** Next.js App Router, React 19, next-intl, Vitest, `react-dom/static` for markup tests.

**Spec:** `docs/superpowers/specs/2026-12-01-whatsapp-copy-language-selector-design.md`

## Global Constraints

- Copy exists in `messages/{he,en,es}.json`; Hebrew is RTL.
- Use logical Tailwind utilities (`ms-`/`me-`/`ps-`/`pe-`); never `ml-`/`mr-`/`pl-`/`pr-` inside `src/`.
- The selector defaults to the signed-in user's app locale on every page load; it does not persist.
- The selector never changes the app UI language.
- `CopyMessage` stays the copy button; the new component owns selection and preview.
- Tests use `react-dom/static` `prerender`; there is no jsdom or Testing Library.
- `npx tsc --noEmit`, `npm run lint`, `npm test` must pass.
- Postgres must be running before tests.

## Review Focus

- **Hebrew direction:** selecting Hebrew must render `dir="rtl"`; pinned in Task 1.
- **Unknown locale fallback:** a missing/unexpected locale must fall back to English; pinned in Task 1.
- **Selected text is copied:** the copy button must receive the selected variant, not the original locale; pinned in Task 1.
- **All three variants reach each card:** sign-up, roster and bill must carry `en`/`he`/`es` with localized dates; pinned in Tasks 2 and 3.
- **Default is the user locale:** the component receives `getLocale()` as `defaultLocale`; pinned in Tasks 2 and 3.

---

### Task 1: Copy variants helper and localized copy component

**Files:**
- Modify: `src/lib/copy.ts`
- Create: `src/components/LocalizedCopyMessage.tsx`
- Modify: `messages/{he,en,es}.json` (add `copy.language`)
- Modify: `tests/unit/copy.test.ts`
- Create: `tests/unit/localizedCopyMessage.test.tsx`

**Interfaces:**
- Produces:
  - `type CopyLocale = 'en' | 'he' | 'es'`
  - `const COPY_LOCALES: readonly CopyLocale[]`
  - `copyVariants(build: (locale: CopyLocale) => string): Record<CopyLocale, string>`
  - `<LocalizedCopyMessage variants defaultLocale label />`

- [ ] **Step 1: Write the failing helper and component tests**

Add to `tests/unit/copy.test.ts`:

```ts
import { copyVariants } from '@/lib/copy'

it('builds one message per copy locale', () => {
  expect(copyVariants(locale => `msg:${locale}`)).toEqual({
    en: 'msg:en',
    he: 'msg:he',
    es: 'msg:es',
  })
})
```

Create `tests/unit/localizedCopyMessage.test.tsx`:

```tsx
import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { expect, it, vi } from 'vitest'

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { useTranslations: () => t }
})
vi.mock('@/components/CopyMessage', () => ({
  default: ({ text, label }: { text: string; label: string }) => (
    <button data-copy={text}>{label}</button>
  ),
}))

import LocalizedCopyMessage from '@/components/LocalizedCopyMessage'

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

const variants = { en: 'English message', he: 'הודעה בעברית', es: 'Mensaje' }

it('starts on the requested language, renders the selector and RTL for Hebrew', async () => {
  const html = await renderHtml(
    <LocalizedCopyMessage variants={variants} defaultLocale="he" label="Copy" />,
  )
  expect(html).toContain('הודעה בעברית')
  expect(html).toContain('dir="rtl"')
  expect(html).toContain('data-copy="הודעה בעברית"')
  expect(html).toContain('English')
  expect(html).toContain('עברית')
  expect(html).toContain('Español')
  expect(html).not.toContain('English message')
})

it('falls back to English for an unknown locale', async () => {
  const html = await renderHtml(
    <LocalizedCopyMessage variants={variants} defaultLocale="fr" label="Copy" />,
  )
  expect(html).toContain('English message')
  expect(html).toContain('dir="ltr"')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/unit/copy.test.ts tests/unit/localizedCopyMessage.test.tsx`
Expected: FAIL — `copyVariants` and the component are missing.

- [ ] **Step 3: Implement the helper and component**

In `src/lib/copy.ts`:

```ts
export type CopyLocale = 'en' | 'he' | 'es'
export const COPY_LOCALES = ['en', 'he', 'es'] as const

export function copyVariants(build: (locale: CopyLocale) => string): Record<CopyLocale, string> {
  return Object.fromEntries(COPY_LOCALES.map(locale => [locale, build(locale)])) as Record<CopyLocale, string>
}
```

In `src/components/LocalizedCopyMessage.tsx` (`'use client'`):
- Props: `{ variants: Record<CopyLocale, string>; defaultLocale: string; label: string }`.
- `LANGUAGE_NAMES = { en: 'English', he: 'עברית', es: 'Español' }`.
- Normalize `defaultLocale` to a `CopyLocale`, falling back to `'en'`, and hold it in `useState`.
- Render a `role="group"` with `aria-label={t('language')}` containing one `type="button"` per locale, `aria-pressed`, native language name, and a selected style.
- Render `<pre dir={selected === 'he' ? 'rtl' : 'ltr'} className="whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-surface-muted border border-line p-4 text-sm text-ink font-mono">{variants[selected]}</pre>`.
- Render `<CopyMessage text={variants[selected]} label={label} />`.
- Use `useTranslations('copy')` for the group label.

Add to all three message files:

```json
"copy": {
  "copied": "...",
  "language": "Message language"
}
```

Use `"שפת ההודעה"` for Hebrew and `"Idioma del mensaje"` for Spanish.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/copy.test.ts tests/unit/localizedCopyMessage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/copy.ts src/components/LocalizedCopyMessage.tsx messages tests/unit/copy.test.ts tests/unit/localizedCopyMessage.test.tsx
git commit -m "feat: add localized copy component"
```

---

### Task 2: Match page sign-up and roster copies

**Files:**
- Modify: `src/app/admin/matches/[id]/page.tsx`
- Modify: `tests/domain/adminMatchPage.test.tsx`

**Interfaces:**
- Consumes: `copyVariants`, `LocalizedCopyMessage`.
- Produces: the match page passes `signupCopies` and `rosterCopies` to two `LocalizedCopyMessage` instances.

- [ ] **Step 1: Write the failing page test**

At the top of `tests/domain/adminMatchPage.test.tsx`, add a capture mock and reset it:

```tsx
let copyProps: { variants: Record<string, string>; defaultLocale: string }[] = []
vi.doMock('@/components/LocalizedCopyMessage', () => ({
  default: (props: { variants: Record<string, string>; defaultLocale: string }) => {
    copyProps.push(props)
    return <pre>{props.variants[props.defaultLocale]}</pre>
  },
}))
```

Add `copyProps = []` in `beforeEach`.

Add:

```tsx
it('passes sign-up and roster copy in all three languages', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  await createMember(testDb, { name: 'Ana' })
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: AdminMatchPage } = await import('@/app/admin/matches/[id]/page')
  await renderHtml(await AdminMatchPage({ params: Promise.resolve({ id: String(match.id) }) }))

  expect(copyProps).toHaveLength(2)
  expect(copyProps.map(copy => Object.keys(copy.variants).sort()))
    .toEqual([['en', 'es', 'he'], ['en', 'es', 'he']])
  expect(copyProps.map(copy => copy.defaultLocale)).toEqual(['en', 'en'])
  expect(copyProps[0].variants.en).toContain('Sign-up is open!')
  expect(copyProps[0].variants.he).toContain('ההרשמה')
  expect(copyProps[0].variants.es).toContain('Inscripciones')
  expect(copyProps[1].variants.en).toContain('Roster for')
  expect(copyProps[1].variants.he).toContain('הסגל')
  expect(copyProps[1].variants.es).toContain('Lista para')
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/adminMatchPage.test.tsx`
Expected: FAIL — `copyProps` is empty because the page still renders `CopyMessage` directly.

- [ ] **Step 3: Wire the page**

In `src/app/admin/matches/[id]/page.tsx`:
- Import `LocalizedCopyMessage` and `copyVariants`; remove the `CopyMessage` import.
- Replace `signupCopy` with:

```ts
const signupCopies = copyVariants(copyLocale => buildGroupMessage('signup_open', copyLocale, {
  date: formatMatchDate(current.kickoffAt, copyLocale),
  venue: current.venue,
  url: `${origin}/`,
}))
```

- Build the roster variants from the same player/taker/backup/holder values, formatting the date per locale:

```ts
const rosterCopies = copyVariants(copyLocale => buildRosterMessage(copyLocale, {
  date: formatMatchDate(current.kickoffAt, copyLocale),
  venue: current.venue,
  players: roster.map(entry => ({
    name: entry.kind === 'guest' ? (entry.guestName ?? '') : (entry.memberName ?? ''),
    guest: entry.kind === 'guest',
  })),
  taker: bagTaker ? display(bagTaker) : null,
  backup: bagDuty?.backup ? display(bagDuty.backup) : null,
  holder: holderForThisMatch ? display(holderForThisMatch) : null,
  url: `${origin}/`,
}))
```

- Replace each `<pre>` + `<CopyMessage>` pair with:

```tsx
<LocalizedCopyMessage variants={signupCopies} defaultLocale={locale} label={t('match.copy.button')} />
```

and

```tsx
<LocalizedCopyMessage variants={rosterCopies} defaultLocale={locale} label={t('match.copy.rosterButton')} />
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/domain/adminMatchPage.test.tsx`
Expected: PASS, including the existing roster HTML test.

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/matches/[id]/page.tsx tests/domain/adminMatchPage.test.tsx
git commit -m "feat: localize match WhatsApp copy"
```

---

### Task 3: Money page bill copy

**Files:**
- Modify: `src/app/admin/money/page.tsx`
- Create: `tests/domain/moneyPage.test.tsx`

**Interfaces:**
- Consumes: `copyVariants`, `LocalizedCopyMessage`.
- Produces: the money page passes `billCopies` to one `LocalizedCopyMessage`.

- [ ] **Step 1: Write the failing money page test**

```tsx
import type { ReactNode } from 'react'
import { prerender } from 'react-dom/static'
import { beforeEach, expect, it, vi } from 'vitest'
import { createMember } from '@/domain/members'
import { requireAdmin } from '@/lib/auth'
import { resetDb, testDb } from '../db'

vi.mock('next-intl/server', () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, has: () => true })
  return { getTranslations: vi.fn(async () => t), getLocale: vi.fn(async () => 'en') }
})
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers({ host: 'admin.example', 'x-forwarded-proto': 'https' })),
}))
vi.mock('@/lib/auth', () => ({ requireAdmin: vi.fn() }))
vi.mock('@/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/db')>(),
  getDb: () => testDb,
}))
vi.doMock('@/components/MoneySummary', () => ({ default: () => null }))
vi.doMock('@/components/BalanceTable', () => ({ default: () => null }))

let copyProps: { variants: Record<string, string>; defaultLocale: string }[] = []
vi.doMock('@/components/LocalizedCopyMessage', () => ({
  default: (props: { variants: Record<string, string>; defaultLocale: string }) => {
    copyProps.push(props)
    return <pre>{props.variants[props.defaultLocale]}</pre>
  },
}))

async function renderHtml(node: ReactNode) {
  const { prelude } = await prerender(node)
  return new Response(prelude).text()
}

beforeEach(async () => {
  await resetDb()
  vi.clearAllMocks()
  copyProps = []
})

it('passes the bill copy in all three languages with the user locale as default', async () => {
  const admin = (await createMember(testDb, { name: 'Boss', role: 'admin' })).member
  vi.mocked(requireAdmin).mockResolvedValue(admin)

  const { default: MoneyPage } = await import('@/app/admin/money/page')
  await renderHtml(await MoneyPage({ searchParams: Promise.resolve({ month: '2027-03' }) }))

  expect(copyProps).toHaveLength(1)
  expect(Object.keys(copyProps[0].variants).sort()).toEqual(['en', 'es', 'he'])
  expect(copyProps[0].defaultLocale).toBe('en')
  expect(copyProps[0].variants.en).toContain('The monthly bill for 2027-03')
  expect(copyProps[0].variants.he).toContain('החשבון החודשי')
  expect(copyProps[0].variants.es).toContain('La cuenta mensual')
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/domain/moneyPage.test.tsx`
Expected: FAIL — `copyProps` is empty.

- [ ] **Step 3: Wire the money page**

In `src/app/admin/money/page.tsx`:
- Import `LocalizedCopyMessage` and `copyVariants`; remove `CopyMessage`.
- Replace `billCopy` with:

```ts
const billCopies = copyVariants(copyLocale => buildGroupMessage('bill_ready', copyLocale, {
  month,
  url: `${origin}/bill`,
}))
```

- Replace the `<pre>` + `<CopyMessage>` pair with:

```tsx
<LocalizedCopyMessage variants={billCopies} defaultLocale={locale} label={t('money.copy.button')} />
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/domain/moneyPage.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/admin/money/page.tsx tests/domain/moneyPage.test.tsx
git commit -m "feat: localize bill WhatsApp copy"
```

---

### Task 4: Docs and full verification

**Files:**
- Add: `docs/superpowers/specs/2026-12-01-whatsapp-copy-language-selector-design.md`
- Add: `docs/superpowers/plans/2026-12-01-whatsapp-copy-language-selector.md`

- [ ] **Step 1: Commit the design and plan**

```bash
git add docs/superpowers/specs/2026-12-01-whatsapp-copy-language-selector-design.md docs/superpowers/plans/2026-12-01-whatsapp-copy-language-selector.md
git commit -m "docs: plan the copy language selector"
```

- [ ] **Step 2: Run the full checks**

Run: `npx tsc --noEmit`
Expected: no output.

Run: `npm run lint`
Expected: no errors.

Run: `npm test`
Expected: all suites pass.

- [ ] **Step 3: Commit any doc touch-ups (only if Step 2 required them)**

If verification forced a docs change, commit it:

```bash
git add docs/superpowers
git commit -m "docs: correct the copy selector plan"
```
