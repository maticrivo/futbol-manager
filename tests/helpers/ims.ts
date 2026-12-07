import { readFileSync } from 'node:fs'
import { vi } from 'vitest'

const LOCATIONS = readFileSync(new URL('../fixtures/ims/locations_info.json', import.meta.url), 'utf8')
/** The default venue link (Kfar HaNoar Onim) and what Google expands it to. */
export const SHORT_VENUE_LINK = 'https://maps.app.goo.gl/WPPALMNQFfW3MX7L6'
export const ONIM = 'https://www.google.com/maps/place/Kfar+HaNoar+Onim/@32.18379,34.9047226,17z/data=!8m2!3d32.183408!4d34.9057407'

export type Hour = { rain_chance: string | null; rain: string; weather_code?: string }

/** The shape of https://ims.gov.il/en/full_forecast_data/<lid>, trimmed to the fields that matter. */
export function imsForecast(lid: number, days: Record<string, Record<string, Hour>>) {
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

/** 19:00–22:00 slots, the window for a 20:00 kickoff. */
export function evening(rain: string[], chance: (string | null)[] = ['40', '40', '40', '40']) {
  return Object.fromEntries(['19:00', '20:00', '21:00', '22:00'].map((h, i) => [h, { rain_chance: chance[i], rain: rain[i] }]))
}

/**
 * Replace fetch with canned Google and IMS answers, so no test touches the network.
 * Mutate the returned state to change the forecast or take IMS down.
 */
export function stubImsFetch(forecastBody = '') {
  const state = { forecastBody, imsDown: false }
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    if (url === SHORT_VENUE_LINK) return new Response(null, { status: 302, headers: { location: ONIM } })
    if (state.imsDown) throw new Error('network down')
    if (url.endsWith('/locations_info')) return new Response(LOCATIONS)
    if (url.includes('/full_forecast_data/')) {
      return new Response(state.forecastBody, { headers: { date: 'Mon, 29 Mar 2027 12:05:00 GMT' } })
    }
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, state }
}
