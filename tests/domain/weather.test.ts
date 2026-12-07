import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { matches, settings } from '@/db/schema'
import { createMatchForDate, type Match } from '@/domain/matches'
import { getMatchRainForecast, locateVenue } from '@/domain/weather'
import { resetDb, testDb } from '../db'
import { evening, imsForecast as forecast, SHORT_VENUE_LINK as SHORT, stubImsFetch } from '../helpers/ims'

let ims: ReturnType<typeof stubImsFetch>

beforeEach(async () => {
  await resetDb()
  ims = stubImsFetch(forecast(16, { '2027-03-30': evening(['0.00', '0.80', '1.20', '0.10'], ['30', '70', '60', '40']) }))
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
  expect(ims.fetchMock.mock.calls.map(([url]) => String(url))).toContain('https://ims.gov.il/en/full_forecast_data/16')
  expect((await reload(match)).weatherLocationId).toBe(16)
})

it('uses the stored point without expanding the venue link again', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await testDb.update(matches).set({ weatherLocationId: 21 }).where(eq(matches.id, match.id))
  ims.state.forecastBody = forecast(21, { '2027-03-30': evening(['0', '0', '0', '0'], ['0', '10', '10', '0']) })

  const result = await getMatchRainForecast(testDb, await reload(match), 'en')
  expect(result).toMatchObject({ level: 'dry', locationName: 'Raanana' })
  expect(ims.fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(SHORT)
})

it('asks IMS in Hebrew for Hebrew and in English otherwise', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  await getMatchRainForecast(testDb, match, 'he')
  await getMatchRainForecast(testDb, await reload(match), 'es')
  const urls = ims.fetchMock.mock.calls.map(([url]) => String(url))
  expect(urls).toContain('https://ims.gov.il/he/full_forecast_data/16')
  expect(urls).toContain('https://ims.gov.il/en/full_forecast_data/16')
})

it('shows nothing while the match is beyond the forecast', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  ims.state.forecastBody = forecast(16, { '2027-03-29': evening(['0', '0', '0', '0']) })
  expect(await getMatchRainForecast(testDb, match, 'en')).toBeNull()

  // IMS publishes mm but not yet a chance about 5 days out.
  ims.state.forecastBody = forecast(16, { '2027-03-30': evening(['0', '0', '0', '0'], ['10', null, '10', '10']) })
  expect(await getMatchRainForecast(testDb, match, 'en')).toBeNull()
})

it('shows nothing when IMS fails or answers something unexpected', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  ims.state.forecastBody = '<html>maintenance</html>'
  expect(await getMatchRainForecast(testDb, match, 'en')).toBeNull()
  ims.state.forecastBody = JSON.stringify({ data: [] })
  expect(await getMatchRainForecast(testDb, await reload(match), 'en')).toBeNull()
  ims.state.imsDown = true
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

it('uses the global rain thresholds from settings', async () => {
  const match = await createMatchForDate(testDb, '2027-03-30')
  // The default forecast peaks at 1.2 mm with 70%: some rain with the default thresholds.
  await testDb.insert(settings).values([
    { key: 'rainPlayableMm', value: '2' },
    { key: 'rainDrizzleChance', value: '80' },
  ])
  expect(await getMatchRainForecast(testDb, match, 'en')).toMatchObject({ level: 'drizzle' })

  await testDb.update(settings).set({ value: '1' }).where(eq(settings.key, 'rainPlayableMm'))
  await testDb.insert(settings).values({ key: 'rainHeavyMm', value: '1.2' })
  expect(await getMatchRainForecast(testDb, await reload(match), 'en')).toMatchObject({ level: 'heavy' })
})
