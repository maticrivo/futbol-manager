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

/** The admin-configurable thresholds between levels (see Admin → Settings). */
export type RainThresholds = {
  /** A chance this high (%) means "maybe drizzle", even with 0 mm forecast. */
  drizzleChance: number
  /** Peak hour at or above this (mm) is real rain, though still playable. */
  playableMm: number
  /** Peak hour at or above this (mm) is heavy rain: likely no football. */
  heavyMm: number
}

export const DEFAULT_RAIN_THRESHOLDS: RainThresholds = { drizzleChance: 30, playableMm: 0.5, heavyMm: 4 }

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

export function rainLevel(
  slots: RainSlot[],
  thresholds: RainThresholds = DEFAULT_RAIN_THRESHOLDS,
): { level: RainLevel; chance: number; peakMm: number } {
  const chance = Math.max(0, ...slots.map(s => s.chance ?? 0))
  const peakMm = Math.max(0, ...slots.map(s => s.mm))
  const storm = slots.some(s => s.weatherCode !== null && STORM_CODES.has(s.weatherCode))

  let level: RainLevel
  if (storm || peakMm >= thresholds.heavyMm) level = 'heavy'
  else if (peakMm >= thresholds.playableMm) level = 'rain'
  else if (peakMm > 0 || chance >= thresholds.drizzleChance) level = 'drizzle'
  else level = 'dry'

  return { level, chance, peakMm }
}
