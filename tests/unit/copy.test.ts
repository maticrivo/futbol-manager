import { expect, it } from 'vitest'
import { buildGroupMessage, buildRosterMessage, copyVariants } from '@/lib/copy'

const locales = ['en', 'he', 'es'] as const
const events = ['signup_open', 'lock_reminder', 'bill_ready'] as const

it('every event in every locale includes the URL', () => {
  for (const locale of locales) {
    for (const event of events) {
      const msg = buildGroupMessage(event, locale, {
        url: 'https://example.test',
        date: 'Tue 30 Mar 20:30',
        venue: 'Campo',
        month: '2026-11',
      })
      expect(msg).toContain('https://example.test')
    }
  }
})

it('never produces empty output', () => {
  for (const locale of locales) {
    for (const event of events) {
      const msg = buildGroupMessage(event, locale, { url: 'https://example.test' })
      expect(msg.trim().length).toBeGreaterThan(0)
    }
  }
})

it('bill_ready includes the month', () => {
  for (const locale of locales) {
    const msg = buildGroupMessage('bill_ready', locale, { url: 'https://example.test', month: '2026-11' })
    expect(msg).toContain('2026-11')
  }
})

it('signup_open includes the date and venue when provided', () => {
  for (const locale of locales) {
    const msg = buildGroupMessage('signup_open', locale, {
      date: 'Tue 30 Mar 20:30',
      venue: 'Campo',
      url: 'https://example.test',
    })
    expect(msg).toContain('20:30')
    expect(msg).toContain('Campo')
  }
})

it('lock_reminder includes the date when provided', () => {
  for (const locale of locales) {
    const msg = buildGroupMessage('lock_reminder', locale, { date: 'Tue 30 Mar 20:30', url: 'https://example.test' })
    expect(msg).toContain('20:30')
  }
})

it('puts the URL on its own line', () => {
  const msg = buildGroupMessage('signup_open', 'en', {
    date: 'Tue 30 Mar 20:30',
    venue: 'Campo',
    url: 'https://example.test',
  })
  expect(msg).toContain('\nhttps://example.test')
})

const roster = {
  date: 'Tue 30 Mar, 20:30',
  venue: 'Campo',
  players: [{ name: 'Ana' }, { name: 'Noa', guest: true }],
  taker: 'Ana',
  backup: 'Beto',
  holder: 'Caro',
  url: 'https://example.test',
}

it('builds a numbered roster with the bag lines', () => {
  const msg = buildRosterMessage('en', roster)
  expect(msg).toContain('Roster for Tue 30 Mar, 20:30 · Campo')
  expect(msg).toContain('1. Ana')
  expect(msg).toContain('2. Noa (guest)')
  expect(msg).toContain('Takes the bag: Ana')
  expect(msg).toContain('Backup: Beto')
  expect(msg).toContain('Currently has the bag: Caro')
  expect(msg.endsWith('\nhttps://example.test')).toBe(true)
})

it('omits bag lines that have no value', () => {
  const msg = buildRosterMessage('en', { ...roster, taker: null, backup: null, holder: null })
  expect(msg).not.toContain('Takes the bag')
  expect(msg).not.toContain('Backup')
  expect(msg).not.toContain('Currently has the bag')
  expect(msg).toContain('1. Ana')
})

it('drops the separator when the venue is empty', () => {
  const msg = buildRosterMessage('en', { ...roster, venue: '' })
  expect(msg).toContain('Roster for Tue 30 Mar, 20:30\n')
})

it('still ends with the URL when the roster is empty', () => {
  const msg = buildRosterMessage('en', { ...roster, players: [], taker: null, backup: null, holder: null })
  expect(msg.split('\n').at(-1)).toBe('https://example.test')
})

it('localizes the roster copy', () => {
  expect(buildRosterMessage('he', roster)).toContain('לוקח את התיק: Ana')
  expect(buildRosterMessage('es', roster)).toContain('Se lleva el bolso: Ana')
})

it('builds one message per copy locale', () => {
  expect(copyVariants(locale => `msg:${locale}`)).toEqual({
    en: 'msg:en',
    he: 'msg:he',
    es: 'msg:es',
  })
})
