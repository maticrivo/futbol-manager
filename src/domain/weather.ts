import { and, eq, isNull } from 'drizzle-orm'
import type { Executor } from '@/db'
import { matches } from '@/db/schema'
import { coordsFromMapUrl, isShortMapLink, nearestImsLocation, type ImsLocation } from '@/lib/geo'
import { getSettings } from './settings'
import { matchWindowSlots, rainLevel, type RainLevel, type RainSlot } from '@/lib/rain'

const IMS = 'https://ims.gov.il'
// ims.gov.il serves its JSON to browsers; a bare client is sometimes refused.
const USER_AGENT = 'Mozilla/5.0 (compatible; futbol-manager)'
const TIMEOUT_MS = 8000
const FORECAST_TTL_S = 60 * 60
const LOCATIONS_TTL_S = 24 * 60 * 60
const FAILED_LOOKUP_TTL_MS = 60 * 60 * 1000

export type RainForecast = {
  level: RainLevel
  chance: number
  peakMm: number
  locationName: string
  /** When the app got this forecast from IMS (it is cached for up to an hour). */
  fetchedAt: Date
}

type WeatherMatch = Pick<typeof matches.$inferSelect, 'id' | 'kickoffAt' | 'venueUrl' | 'weatherLocationId'>

function imsLang(locale: string): 'he' | 'en' {
  return locale === 'he' ? 'he' : 'en'
}

async function imsGet(path: string, revalidate: number): Promise<{ body: unknown; date: Date | null }> {
  const res = await fetch(IMS + path, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    next: { revalidate },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const date = res.headers.get('date')
  return { body: await res.json(), date: date ? new Date(date) : null }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function listImsLocations(locale: string): Promise<ImsLocation[]> {
  const { body } = await imsGet(`/${imsLang(locale)}/locations_info`, LOCATIONS_TTL_S)
  if (!isRecord(body) || !isRecord(body.data)) throw new Error('unexpected locations_info shape')
  const locations: ImsLocation[] = []
  for (const raw of Object.values(body.data)) {
    if (!isRecord(raw)) continue
    const lid = Number(raw.lid)
    const lat = Number(raw.lat)
    const lon = Number(raw.lon)
    if (Number.isInteger(lid) && Number.isFinite(lat) && Number.isFinite(lon) && typeof raw.name === 'string') {
      locations.push({ lid, name: raw.name.trim(), lat, lon })
    }
  }
  if (locations.length === 0) throw new Error('no IMS locations')
  return locations
}

/** Follow a short map link (a few hops at most) until it carries coordinates. */
async function venueCoords(venueUrl: string) {
  let url = venueUrl
  for (let hop = 0; hop < 3; hop++) {
    const coords = coordsFromMapUrl(url)
    if (coords || !isShortMapLink(url)) return coords
    const res = await fetch(url, {
      redirect: 'manual',
      cache: 'no-store',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const next = res.headers.get('location')
    if (!next) return null
    url = new URL(next, url).toString()
  }
  return coordsFromMapUrl(url)
}

// Links that could not be located, so a bad link doesn't hit Google on every page view.
const failedLookups = new Map<string, number>()

/**
 * The IMS point nearest a venue map link, with its distance, or null when the link
 * can't be located (no coordinates, short link that doesn't expand, nothing within 15 km).
 */
export async function locateVenue(
  venueUrl: string | null,
  locale: string,
): Promise<{ location: ImsLocation; km: number } | null> {
  if (!venueUrl) return null
  const failedAt = failedLookups.get(venueUrl)
  if (failedAt !== undefined && Date.now() - failedAt < FAILED_LOOKUP_TTL_MS) return null
  try {
    const coords = await venueCoords(venueUrl)
    const nearest = coords ? nearestImsLocation(coords, await listImsLocations(locale)) : null
    if (!nearest) failedLookups.set(venueUrl, Date.now())
    return nearest
  } catch (error) {
    // Network or IMS trouble: not the link's fault, so don't remember it as a failure.
    console.warn('[weather] could not locate venue', { venueUrl, error: String(error) })
    return null
  }
}

/** The match's forecast point: the stored one, or derived from its venue link and stored. */
async function matchLocation(db: Executor, match: WeatherMatch, locale: string): Promise<ImsLocation | null> {
  if (match.weatherLocationId !== null) {
    const stored = (await listImsLocations(locale)).find(l => l.lid === match.weatherLocationId)
    if (stored) return stored
  }
  const located = await locateVenue(match.venueUrl, locale)
  if (!located) return null
  // Only fill it while the venue link is still the one it was derived from.
  await db.update(matches)
    .set({ weatherLocationId: located.location.lid })
    .where(and(
      eq(matches.id, match.id),
      match.venueUrl === null ? isNull(matches.venueUrl) : eq(matches.venueUrl, match.venueUrl),
    ))
  return located.location
}

function parseSlot(raw: unknown): RainSlot | null {
  if (!isRecord(raw)) return null
  const chance = raw.rain_chance === null || raw.rain_chance === undefined ? null : Number(raw.rain_chance)
  const mm = Number(raw.rain ?? 0)
  if (chance === null || !Number.isFinite(chance) || !Number.isFinite(mm)) return null
  const code = raw.weather_code
  return { chance, mm, weatherCode: typeof code === 'string' || typeof code === 'number' ? String(code) : null }
}

/**
 * The rain forecast for the match hours, or null when there is none to show: the venue
 * can't be located, IMS has no (complete) forecast for those hours yet, or IMS failed.
 * Never throws.
 */
export async function getMatchRainForecast(
  db: Executor,
  match: WeatherMatch,
  locale: string,
): Promise<RainForecast | null> {
  try {
    const location = await matchLocation(db, match, locale)
    if (!location) return null
    const { body, date } = await imsGet(`/${imsLang(locale)}/full_forecast_data/${location.lid}`, FORECAST_TTL_S)
    if (!isRecord(body) || !isRecord(body.data)) throw new Error('unexpected full_forecast_data shape')
    const days = body.data

    const slots: RainSlot[] = []
    for (const { date: day, hour } of matchWindowSlots(match.kickoffAt)) {
      const dayData = days[day]
      const slot = isRecord(dayData) && isRecord(dayData.hourly) ? parseSlot(dayData.hourly[hour]) : null
      if (!slot) return null // too far ahead, or an incomplete forecast
      slots.push(slot)
    }

    const settings = await getSettings(db)
    const thresholds = {
      drizzleChance: settings.rainDrizzleChance,
      playableMm: settings.rainPlayableMm,
      heavyMm: settings.rainHeavyMm,
    }
    return { ...rainLevel(slots, thresholds), locationName: location.name, fetchedAt: date ?? new Date() }
  } catch (error) {
    console.warn('[weather] no forecast', { matchId: match.id, error: String(error) })
    return null
  }
}
