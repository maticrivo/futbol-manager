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
