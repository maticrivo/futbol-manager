export type RainLevel = 'dry' | 'drizzle' | 'rain' | 'heavy'

/** One hourly IMS forecast slot, already parsed. */
export type RainSlot = {
  chance: number | null
  mm: number
  weatherCode: string | null
}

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
