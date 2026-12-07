import { DateTime } from 'luxon'
import { TZ } from './time'

export type RainLevel = 'dry' | 'drizzle' | 'rain' | 'heavy'

/** One hourly IMS forecast slot, already parsed. */
export type RainSlot = {
  chance: number | null
  mm: number
  weatherCode: string | null
}

/** An hourly slot key in Israel time, as IMS publishes it. */
export type SlotKey = { date: string; hour: string }

/** Peak hour at or above this is heavy rain: likely no football. */
export const HEAVY_MM = 4
/** Peak hour at or above this is real rain, though still playable. */
export const RAIN_MM = 0.5
/** A chance this high means "maybe drizzle", even with 0 mm forecast. */
export const DRIZZLE_CHANCE = 30
/** IMS weather codes for thunderstorms and stormy weather: lightning stops play. */
export const STORM_CODES = new Set(['1020', '1510'])

/**
 * Hourly slots from one hour before kickoff to two hours after it, in Israel time.
 * For a 20:00 kickoff: 19:00, 20:00, 21:00 and 22:00.
 */
export function matchWindowSlots(kickoffAt: Date): SlotKey[] {
  const kickoff = DateTime.fromJSDate(kickoffAt, { zone: TZ })
  const first = kickoff.minus({ hours: 1 }).startOf('hour')
  const end = kickoff.plus({ hours: 2 })
  const last = end.equals(end.startOf('hour')) ? end : end.startOf('hour').plus({ hours: 1 })
  const slots: SlotKey[] = []
  for (let at = first; at <= last; at = at.plus({ hours: 1 })) {
    slots.push({ date: at.toISODate()!, hour: at.toFormat('HH:00') })
  }
  return slots
}

export function rainLevel(slots: RainSlot[]): { level: RainLevel; chance: number; peakMm: number } {
  const chance = Math.max(0, ...slots.map(s => s.chance ?? 0))
  const peakMm = Math.max(0, ...slots.map(s => s.mm))
  const storm = slots.some(s => s.weatherCode !== null && STORM_CODES.has(s.weatherCode))

  let level: RainLevel
  if (storm || peakMm >= HEAVY_MM) level = 'heavy'
  else if (peakMm >= RAIN_MM) level = 'rain'
  else if (peakMm > 0 || chance >= DRIZZLE_CHANCE) level = 'drizzle'
  else level = 'dry'

  return { level, chance, peakMm }
}
