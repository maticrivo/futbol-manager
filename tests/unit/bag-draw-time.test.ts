import { expect, it } from 'vitest'
import { resolveBagDrawAt } from '@/domain/bag'

const kickoffAt = new Date('2027-03-30T17:00:00Z')
const lockAt = new Date('2027-03-30T11:00:00Z')

it('counts back from kickoff when the match has no override', () => {
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: null }, { bagDrawMinutesBeforeKickoff: 90 })
  expect(at.toISOString()).toBe('2027-03-30T15:30:00.000Z')
})

it('lets a per-match override win over the global rule', () => {
  const override = new Date('2027-03-30T14:00:00Z')
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: override }, { bagDrawMinutesBeforeKickoff: 90 })
  expect(at.toISOString()).toBe(override.toISOString())
})

it('clamps an override that lands before the roster locks', () => {
  const override = new Date('2027-03-29T09:00:00Z')
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: override }, { bagDrawMinutesBeforeKickoff: 90 })
  expect(at.toISOString()).toBe(lockAt.toISOString())
})

it('never runs before the roster locks', () => {
  const at = resolveBagDrawAt({ kickoffAt, lockAt, bagDrawAt: null }, { bagDrawMinutesBeforeKickoff: 1440 })
  expect(at.toISOString()).toBe(lockAt.toISOString())
})
