import { describe, expect, it } from 'vitest'
import { rainLevel, type RainSlot } from '@/lib/rain'
import { forecastHours, imsHourKey } from '@/lib/time'

const matchWindowSlots = (kickoffAt: Date) => forecastHours(kickoffAt).map(imsHourKey)

const slot = (mm: number, chance: number | null = 50, weatherCode: string | null = '1540'): RainSlot =>
  ({ mm, chance, weatherCode })

describe('forecastHours + imsHourKey', () => {
  it('covers an hour before to two hours after an on-the-hour kickoff', () => {
    // 20:00 Israel time in winter (UTC+2)
    expect(matchWindowSlots(new Date('2026-12-08T18:00:00Z'))).toEqual([
      { date: '2026-12-08', hour: '19:00' },
      { date: '2026-12-08', hour: '20:00' },
      { date: '2026-12-08', hour: '21:00' },
      { date: '2026-12-08', hour: '22:00' },
    ])
  })

  it('widens to whole hours for a half-past kickoff', () => {
    // 20:30 → 19:30 .. 22:30 → slots 19:00 .. 23:00
    expect(matchWindowSlots(new Date('2026-12-08T18:30:00Z')).map(s => s.hour))
      .toEqual(['19:00', '20:00', '21:00', '22:00', '23:00'])
  })

  it('reads the next day after midnight', () => {
    expect(matchWindowSlots(new Date('2026-12-08T21:00:00Z'))).toEqual([
      { date: '2026-12-08', hour: '22:00' },
      { date: '2026-12-08', hour: '23:00' },
      { date: '2026-12-09', hour: '00:00' },
      { date: '2026-12-09', hour: '01:00' },
    ])
  })

  it('uses Israel summer time', () => {
    // 20:00 Israel time in summer (UTC+3)
    expect(matchWindowSlots(new Date('2027-06-08T17:00:00Z')).map(s => s.hour))
      .toEqual(['19:00', '20:00', '21:00', '22:00'])
  })
})

describe('rainLevel', () => {
  it('is dry with no rain and a low chance', () => {
    expect(rainLevel([slot(0, 10), slot(0, 25)])).toEqual({ level: 'dry', chance: 25, peakMm: 0 })
  })

  it('is drizzle with a high chance even at 0 mm', () => {
    expect(rainLevel([slot(0, 80), slot(0, 55)]).level).toBe('drizzle')
    expect(rainLevel([slot(0, 30)]).level).toBe('drizzle')
  })

  it('is drizzle with a trace of rain', () => {
    expect(rainLevel([slot(0.04, 10)]).level).toBe('drizzle')
    expect(rainLevel([slot(0.49)]).level).toBe('drizzle')
  })

  it('is rain from 0.5 mm in the peak hour', () => {
    expect(rainLevel([slot(0.1), slot(0.5)]).level).toBe('rain')
    expect(rainLevel([slot(3.99)]).level).toBe('rain')
  })

  it('judges by the peak hour, not the total', () => {
    // 4 × 0.4 mm = 1.6 mm in total, but never more than drizzle in any hour
    expect(rainLevel([slot(0.4), slot(0.4), slot(0.4), slot(0.4)]).level).toBe('drizzle')
  })

  it('is heavy from 4 mm in the peak hour', () => {
    expect(rainLevel([slot(0), slot(4)])).toEqual({ level: 'heavy', chance: 50, peakMm: 4 })
  })

  it('is heavy with thunderstorms or stormy weather whatever the mm', () => {
    expect(rainLevel([slot(0, 40, '1020')]).level).toBe('heavy')
    expect(rainLevel([slot(0.2, 40, '1510')]).level).toBe('heavy')
  })
})

it('applies custom thresholds', () => {
  const thresholds = { drizzleChance: 60, playableMm: 2, heavyMm: 8 }
  expect(rainLevel([slot(0, 50)], thresholds).level).toBe('dry')
  expect(rainLevel([slot(1.5)], thresholds).level).toBe('drizzle')
  expect(rainLevel([slot(4)], thresholds).level).toBe('rain')
  expect(rainLevel([slot(8)], thresholds).level).toBe('heavy')
  expect(rainLevel([slot(0, 10, '1020')], thresholds).level).toBe('heavy')
})
