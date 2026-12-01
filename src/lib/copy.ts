export type CopyLocale = 'en' | 'he' | 'es'
export const COPY_LOCALES = ['en', 'he', 'es'] as const

export function copyVariants(build: (locale: CopyLocale) => string): Record<CopyLocale, string> {
  return Object.fromEntries(COPY_LOCALES.map(locale => [locale, build(locale)])) as Record<CopyLocale, string>
}

export type CopyEvent = 'signup_open' | 'lock_reminder' | 'bill_ready'

export type CopyInput = {
  date?: string
  venue?: string
  url: string
  month?: string
}

const copy: Record<CopyEvent, Record<'en' | 'he' | 'es', { emoji: string; text: string }>> = {
  signup_open: {
    he: { emoji: '⚽', text: 'ההרשמה נפתחה! אפשר להירשם למשחק ב־{{date}}. {{venue}}' },
    en: { emoji: '⚽', text: 'Sign-up is open! Join the match on {{date}}. {{venue}}' },
    es: { emoji: '⚽', text: '¡Inscripciones abiertas! Anotate al partido del {{date}}. {{venue}}' },
  },
  lock_reminder: {
    he: { emoji: '🔒', text: 'תזכורת: ההרשמה נסגרת בקרוב. עדכנו את ההרשמה למשחק ב־{{date}}.' },
    en: { emoji: '🔒', text: 'Reminder: sign-up closes soon. Update your sign-up for the match on {{date}}.' },
    es: { emoji: '🔒', text: 'Recordatorio: la inscripción cierra pronto. Actualizá tu inscripción al partido del {{date}}.' },
  },
  bill_ready: {
    he: { emoji: '🧾', text: 'החשבון החודשי של {{month}} מוכן לצפייה.' },
    en: { emoji: '🧾', text: 'The monthly bill for {{month}} is ready to view.' },
    es: { emoji: '🧾', text: 'La cuenta mensual de {{month}} está lista.' },
  },
}

/**
 * Builds a group-chat (e.g. WhatsApp) message for an event, mirroring the
 * notification copy: an emoji, the localized sentence with any date/venue/month
 * substituted, and the URL on its own line.
 */
export function buildGroupMessage(event: CopyEvent, locale: string, input: CopyInput): string {
  const entry = copy[event][locale === 'he' || locale === 'es' ? locale : 'en']
  const substitutions: Record<string, string> = {
    date: input.date ?? '',
    venue: input.venue ?? '',
    month: input.month ?? '',
  }
  const text = entry.text
    .replace(/\{\{(date|month|venue)\}\}/g, (_, key: string) => substitutions[key])
    .replace(/\s{2,}/g, ' ')
    .trim()
  return `${entry.emoji} ${text}\n${input.url}`
}

export type RosterPlayer = { name: string; guest?: boolean }

export type RosterCopyInput = {
  date: string
  venue: string
  players: readonly RosterPlayer[]
  taker?: string | null
  backup?: string | null
  holder?: string | null
  url: string
}

const rosterCopy: Record<'en' | 'he' | 'es', {
  heading: string
  guest: string
  taker: string
  backup: string
  holder: string
}> = {
  en: {
    heading: 'Roster for {{where}}',
    guest: 'guest',
    taker: 'Takes the bag',
    backup: 'Backup',
    holder: 'Currently has the bag',
  },
  he: {
    heading: 'הסגל למשחק ב־{{where}}',
    guest: 'אורח',
    taker: 'לוקח את התיק',
    backup: 'גיבוי',
    holder: 'כרגע עם התיק',
  },
  es: {
    heading: 'Lista para el partido del {{where}}',
    guest: 'invitado',
    taker: 'Se lleva el bolso',
    backup: 'Suplente',
    holder: 'Actualmente tiene el bolso',
  },
}

/**
 * Builds the group-chat roster message: a heading with date and venue, the
 * numbered roster, the bag taker/backup and who currently has the bag, then
 * the URL on its own line. Optional lines are omitted rather than left blank.
 */
export function buildRosterMessage(locale: string, input: RosterCopyInput): string {
  const entry = rosterCopy[locale === 'he' || locale === 'es' ? locale : 'en']
  const where = [input.date, input.venue].filter(Boolean).join(' · ')
  const lines = [`⚽ ${entry.heading.replace('{{where}}', where)}`]

  input.players.forEach((player, index) => {
    lines.push(`${index + 1}. ${player.name}${player.guest ? ` (${entry.guest})` : ''}`)
  })

  if (input.taker) lines.push(`🎒 ${entry.taker}: ${input.taker}`)
  if (input.backup) lines.push(`🛟 ${entry.backup}: ${input.backup}`)
  if (input.holder) lines.push(`📦 ${entry.holder}: ${input.holder}`)
  lines.push(input.url)

  return lines.join('\n')
}
