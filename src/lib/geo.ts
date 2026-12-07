export type Coords = { lat: number; lon: number }
export type ImsLocation = Coords & { lid: number; name: string }

const PIN = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/
const CENTRE = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/
const PAIR = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/

function valid(lat: number, lon: number): Coords | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat, lon }
}

/**
 * Coordinates from a map link: a Google Maps place pin (!3d…!4d…), a map centre (@lat,lon),
 * or a query (q= / ll= / query=, which also covers Waze). Null when the link has none.
 */
export function coordsFromMapUrl(url: string): Coords | null {
  let decoded = url
  try {
    decoded = decodeURIComponent(url)
  } catch {
    // keep the raw link
  }
  const pin = decoded.match(PIN)
  if (pin) return valid(Number(pin[1]), Number(pin[2]))
  const centre = decoded.match(CENTRE)
  if (centre) return valid(Number(centre[1]), Number(centre[2]))
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  for (const key of ['q', 'll', 'query', 'destination']) {
    const pair = parsed.searchParams.get(key)?.match(PAIR)
    if (pair) return valid(Number(pair[1]), Number(pair[2]))
  }
  return null
}

/** Short links that must be expanded (followed once) before they carry coordinates. */
export function isShortMapLink(url: string): boolean {
  try {
    const { hostname, pathname } = new URL(url)
    return hostname === 'maps.app.goo.gl' || (hostname === 'goo.gl' && pathname.startsWith('/maps'))
  } catch {
    return false
  }
}

/** Distance in km. Equirectangular: plenty accurate at the scale of Israel. */
export function distanceKm(a: Coords, b: Coords): number {
  const rad = Math.PI / 180
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad)
  const y = (b.lat - a.lat) * rad
  return Math.hypot(x, y) * 6371
}

export function nearestImsLocation(
  coords: Coords,
  locations: ImsLocation[],
  maxKm = 15,
): { location: ImsLocation; km: number } | null {
  let best: { location: ImsLocation; km: number } | null = null
  for (const location of locations) {
    const km = distanceKm(coords, location)
    if (!best || km < best.km) best = { location, km }
  }
  return best && best.km <= maxKm ? best : null
}
