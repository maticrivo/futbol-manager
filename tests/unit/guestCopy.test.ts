import { expect, it } from 'vitest'
import en from '../../messages/en.json'
import es from '../../messages/es.json'
import he from '../../messages/he.json'

const keys = ['match.guestName', 'match.guestNamePlaceholder']

function lookup(messages: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages)
}

it.each([['en', en], ['es', es], ['he', he]] as const)('has every guest form string in %s', (_, messages) => {
  for (const key of keys) {
    const value = lookup(messages, key)
    expect(typeof value === 'string' && value.trim().length > 0, key).toBe(true)
  }
})
