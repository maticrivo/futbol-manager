'use client'

import { useState } from 'react'
import { useTranslations } from 'next-intl'
import { COPY_LOCALES, type CopyLocale } from '@/lib/copy'
import CopyMessage from './CopyMessage'

const LANGUAGE_NAMES: Record<CopyLocale, string> = {
  en: 'English',
  he: 'עברית',
  es: 'Español',
}

function normalizeLocale(locale: string): CopyLocale {
  return (COPY_LOCALES as readonly string[]).includes(locale) ? (locale as CopyLocale) : 'en'
}

export default function LocalizedCopyMessage({ variants, defaultLocale, label }: {
  variants: Record<CopyLocale, string>
  defaultLocale: string
  label: string
}) {
  const t = useTranslations('copy')
  const [selected, setSelected] = useState<CopyLocale>(() => normalizeLocale(defaultLocale))

  return (
    <div className="space-y-3">
      <div role="group" aria-label={t('language')} className="flex flex-wrap gap-2">
        {COPY_LOCALES.map(locale => (
          <button
            key={locale}
            type="button"
            lang={locale}
            dir="auto"
            aria-pressed={selected === locale}
            onClick={() => setSelected(locale)}
            className="cursor-pointer rounded border border-line bg-surface px-2 py-1 text-xs font-medium text-ink aria-pressed:font-semibold aria-pressed:border-primary"
          >
            {LANGUAGE_NAMES[locale]}
          </button>
        ))}
      </div>
      <pre dir={selected === 'he' ? 'rtl' : 'ltr'} className="whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-surface-muted border border-line p-4 text-sm text-ink font-mono">{variants[selected]}</pre>
      <CopyMessage text={variants[selected]} label={label} />
    </div>
  )
}
