import { eq } from 'drizzle-orm'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { matches } from '@/db/schema'
import { createMatchForDate, type Match } from '@/domain/matches'
import { getMatchRainForecast, locateVenue } from '@/domain/weather'
import { resetDb, testDb } from '../db'

const LOCATIONS = readFileSync(new URL('../fixtures/ims/locations_info.json', import.meta.url), 'utf8')
const SHORT = 'https://maps.app.goo.gl/WPPALMNQFfW3MX7L6'
const ONIM = 'https://www.google.com/maps/place/Kfar+HaNoar+Onim/@32.18379,34.9047226,17z/data=!8m2!3d32.183408!4d34.9057407'

type Hour = { rain_chance: string | null; rain: string; weather_code?: string }

// The shape of https://ims.gov.il/en/full_forecast_data/<lid>, trimmed to the fields that matter.
function forecast(lid: number, days: Record<string, Record<string, Hour>>) {
  const data: Record<string, unknown> = {}
  for (const [day, hours] of Object.entries(days)) {
    data[day] = {
      daily: { lid: String(lid), forecast_date: day, weather_code: '1560' },
      hourly: Object.fromEntries(Object.entries(hours).map(([hour, h]) => [hour, {
        lid: String(lid), day, hour: hour.slice(0, 2), weather_code: h.weather_code ?? '1540',
        rain_chance: h.rain_chance, rain: h.rain, temperature: '14', created: '2027-03-24 20:03:19',
      }])),
    }
  }
  return JSON.stringify({ data })
}

const evening = (rain: string[], chance: (string | null)[] = ['40', '40', '40', '40']) =>
  Object.fromEntries(['19:00', '20:00', '21:00', '22:00'].map((h, i) => [h, { rain_chance: chance[i], rain: rain[i] }]))

let forecastBody = ''
let imsDown = false
const fetchMock = vi.fn(async (input: string | URL | Request) => {
  const url = String(input)
  if (url === SHORT) return new Response(null, { status: 302, headers: { location: ONIM } })
  if (imsDown) throw new Error('network down')
  if (url.endsWith('/locations_info')) return new Response(LOCATIONS)
  if (url.includes('/full_forecast_data/')) {
    return new Response(forecastBody, { headers: { date: 'Mon, 29 Mar 2027 12:05:00 GMT' } })
  }
  return new Response('not found', { status: 404 })
})

beforeEach(async () => {
  await resetDb()
  fetchMock.mockClear()
  imsDown = false
  forecastBody = forecast(16, { '2027-03-30': evening(['0.00', '0.80', '1.20', '0.10'], ['30', '70', '60', '40']) })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function reload(match: Match) {
  return (await testDb.select().from(matches).where(eq(matches.id, match.id)))[0]
}

it('finds the venue on the map, stores the point and returns the level', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  expect(match.venueUrl).toBe(SHORT)

  expect(await getMatchRainForecast(testDb, match, 'en')).toEqual({
    level: 'rain', chance: 70, peakMm: 1.2, locationName: 'Kfar Sava',
    fetchedAt: new Date('2027-03-29T12:05:00Z'),
  })
  expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain('https://ims.gov.il/en/full_forecast_data/16')
  expect((await reload(match)).weatherLocationId).toBe(16)
})

it('uses the stored point without expanding the venue link again', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ weatherLocationId: 21 }).where(eq(matches.id, match.id))
  forecastBody = forecast(21, { '2027-03-30': evening(['0', '0', '0', '0'], ['0', '10', '10', '0']) })

  const result = await getMatchRainForecast(testDb, await reload(match), 'en')
  expect(result).toMatchObject({ level: 'dry', locationName: 'Raanana' })
  expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(SHORT)
})

it('asks IMS in Hebrew for Hebrew and in English otherwise', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await getMatchRainForecast(testDb, match, 'he')
  await getMatchRainForecast(testDb, await reload(match), 'es')
  const urls = fetchMock.mock.calls.map(([url]) => String(url))
  expect(urls).toContain('https://ims.gov.il/he/full_forecast_data/16')
  expect(urls).toContain('https://ims.gov.il/en/full_forecast_data/16')
})

it('shows nothing while the match is beyond the forecast', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  forecastBody = forecast(16, { '2027-03-29': evening(['0', '0', '0', '0']) })
  expect(await getMatchRainForecast(testDb, match, 'en')).toBeNull()

  // IMS publishes mm but not yet a chance about 5 days out.
  forecastBody = forecast(16, { '2027-03-30': evening(['0', '0', '0', '0'], ['10', null, '10', '10']) })
  expect(await getMatchRainForecast(testDb, match, 'en')).toBeNull()
})

it('shows nothing when IMS fails or answers something unexpected', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  forecastBody = '<html>maintenance</html>'
  expect(await getMatchRainForecast(testDb, match, 'en')).toBeNull()
  forecastBody = JSON.stringify({ data: [] })
  expect(await getMatchRainForecast(testDb, await reload(match), 'en')).toBeNull()
  imsDown = true
  expect(await getMatchRainForecast(testDb, await reload(match), 'en')).toBeNull()
})

it('shows nothing for a venue that cannot be located', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ venueUrl: 'https://maps.google.com/?q=Somewhere' }).where(eq(matches.id, match.id))
  expect(await getMatchRainForecast(testDb, await reload(match), 'en')).toBeNull()
  expect((await reload(match)).weatherLocationId).toBeNull()

  // Eilat: no point in the fixture within 15 km
  expect(await locateVenue('https://maps.google.com/?q=29.55,34.95', 'en')).toBeNull()
  expect(await locateVenue(null, 'en')).toBeNull()
})

it('locates the venue with its distance for the admin page', async () => {
  const located = await locateVenue(SHORT, 'en')
  expect(located?.location).toMatchObject({ lid: 16, name: 'Kfar Sava' })
  expect(located?.km).toBeCloseTo(1.2, 1)
})
