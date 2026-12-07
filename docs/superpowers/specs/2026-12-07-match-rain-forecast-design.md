# Match rain forecast

GitHub issue: #7 ("Agregar probabilidad / cantidad de precipitaciones para
el partido", using the IMS API).

## Intent

In winter the first question in the group is "is it going to rain on
Tuesday?". Everyone checks a different app, at a different time, for a
different town. This change puts one forecast, for the venue and the match
hours, on the home page, from the Israel Meteorological Service (IMS).

Millimetres mean little to most people, so the forecast is shown as one of
three rain levels that answer the real question: can we play? The pitch is
synthetic grass, so it drains well. Only heavy rain or a storm stops play.

## Goals

- The home page shows a small rain widget for the upcoming match: a level,
  the chance of rain, and the peak amount, for the hours around kickoff.
- Every member sees it. It is advice only: it never cancels a match or
  sends a push.
- The forecast point always follows the match's venue. There is no
  separate weather setting: the app finds the IMS point nearest to the
  venue's map link (today Kfar Saba, 1.2 km from Kfar HaNoar Onim), so a
  new venue brings its own forecast with no code or settings change.
- If IMS is slow, down, or has no forecast for match day yet, the page
  renders as it does today, without the widget.

## Non-goals

- Pushes or WhatsApp copy about rain. That can be a follow-up once the
  levels have proven useful.
- Radar, wind, temperature, or a multi-day outlook.
- Auto-cancelling a match. That stays an admin decision.
- Forecasts for past matches (phases `played` and `cancelled`).

## Data source

IMS publishes the JSON that ims.gov.il itself uses. No key is needed.

- `GET https://ims.gov.il/{en|he}/full_forecast_data/{lid}`: forecasts by
  date (`YYYY-MM-DD`, Israel time), each with `hourly["HH:00"]` entries
  that carry `rain_chance` (%, string, may be `null`), `rain` (mm, string),
  `weather_code`, and `created`. The data reaches about 7 days ahead, but
  `rain_chance` is `null` beyond about 5 days.
- `GET https://ims.gov.il/{en|he}/locations_info`: the 175 forecast points
  (`lid`, localized `name`, `lat`, `lon`). The app uses it to find the point
  nearest the venue.

Requests are sent from the server with a browser-like `User-Agent` and an
8-second timeout. They are cached with Next's fetch cache
(`next: { revalidate: 3600 }` for the forecast, `86400` for locations;
`cacheComponents` is off in this app), so one cold request per hour per
point reaches IMS, however many members open the app.

Risk: the app runs on Vercel, outside Israel. The endpoints answered from
here without trouble, but if IMS starts blocking foreign or datacenter
traffic, the widget just disappears (see Failure handling).

## The forecast window

From one hour before kickoff to two hours after it: for a 20:00 kickoff,
the hourly slots 19:00, 20:00, 21:00 and 22:00. In general, the slots from
`floor(kickoff − 1h)` to `ceil(kickoff + 2h)`, in Israel time. A window
that crosses midnight reads the next day's slots too.

The hour before kickoff counts because rain then means a wet trip and a
soaked pitch, even if it stops at kickoff.

## Rain levels

The level is chosen from the slots in the window, in this order:

| Level | Shown as | Rule |
| --- | --- | --- |
| 3 · heavy | Heavy rain, likely no football | any slot ≥ 4 mm, or a thunderstorm/stormy weather code (`1020`, `1510`) in any slot |
| 2 · rain | Some rain, still playable | peak slot ≥ 0.5 mm |
| 1 · drizzle | Drizzle, you'll barely get wet | total > 0 mm, or peak chance ≥ 30% |
| 0 · dry | No rain expected | everything else |

The peak hour is used instead of the total because a short downpour
decides whether we can play. A long light drizzle does not. Thunderstorms
count as heavy whatever the millimetres, because lightning stops play.

A slot with a high chance and 0 mm (IMS often gives 80% with 0.00 mm) is
shown as drizzle, not dry, so the level never says "no rain" next to a
high percentage.

### Thresholds are global settings

The three numbers (drizzle chance 30%, rain 0.5 mm/h, heavy 4 mm/h) are
app-wide settings, not per match, so admins can tune them after a few rainy
Tuesdays without a deploy. They live in Admin → Settings, in a "Rain
forecast levels" group:

| Setting | Default | Valid |
| --- | --- | --- |
| `rainDrizzleChance` | 30 | integer 1–100 (%) |
| `rainPlayableMm` | 0.5 | number > 0 and ≤ 100 (mm/h), below `rainHeavyMm` |
| `rainHeavyMm` | 4 | number > 0 and ≤ 100 (mm/h), above `rainPlayableMm` |

The "below/above" rule is checked against the saved value of the other
setting when only one is changed. Thunderstorm and stormy codes always
count as heavy and are not configurable. The levels are computed when the
page renders, so a change shows on the next page load; the cached IMS
response is not affected. `rainLevel` takes the thresholds as an argument,
defaulting to the values above.

## What members see

A compact card on the home page, below the match card and above the
countdown, shown in phases `before`, `open`, `guest`, and `locked`:

```
☂  Some rain, still playable
   Chance of rain 70% · up to 1.2 mm/h · 19:00–22:00
   IMS forecast · Kfar Saba · updated 14:05
```

- Icon and badge colour by level: dry neutral, drizzle secondary, rain warning,
  heavy danger (existing `Badge` variants).
- "Chance of rain" is the highest `rain_chance` in the window, "up to" is
  the peak hourly mm. The mm line is left out when the peak is 0.
- The source line names the IMS point, in the viewer's locale (English
  names for `es`), and when the app last fetched the forecast, which
  matters close to kickoff.
- All copy is in `en`, `es`, and `he`. Numbers and times are wrapped in
  `<bdi>` for RTL, as elsewhere.

The widget is hidden when:

- the match is `played` or `cancelled`;
- IMS has no forecast for match day yet, or any slot in the window has a
  `null` `rain_chance` (more than about 5 days ahead);
- the request fails, times out, or returns something unexpected.

## Forecast location: follows the venue

Each match already stores its own `venue` and `venue_url` (copied from
settings when the match is created, editable per match). The forecast point
is derived from that link and nothing else.

1. **Coordinates from the map link.** Parse, in order: a place pin
   (`!3d<lat>!4d<lon>`), a map centre (`@<lat>,<lon>`), or a query
   (`q=`/`ll=<lat>,<lon>`, which also covers Waze links). Short links
   (`maps.app.goo.gl`, `goo.gl/maps`) are first expanded by requesting them
   with `redirect: 'manual'` and reading the `Location` header. The
   current venue link expands to `…!3d32.183408!4d34.9057407…`.
2. **Nearest IMS point.** Distance to each point in `locations_info`
   (equirectangular is accurate enough at this scale). If the nearest
   point is more than 15 km away, there is no forecast.
3. **Stored on the match.** New nullable column
   `matches.weather_location_id` (smallint). It is filled the first time
   the forecast is needed and the column is empty, so existing matches need
   no backfill. Any change to a match's `venue_url` sets it back to `NULL`,
   so the next read derives it again. That is the only place it is reset,
   and the only way it is written is from the venue link, so the two cannot
   drift apart.
4. **If the link can't be located** (no link, no coordinates in it, short
   link that doesn't expand, nearest point too far), the column stays
   `NULL` and the widget is hidden. Failed lookups are remembered in memory
   for an hour per server instance, so a bad link doesn't hit Google on
   every page view. Only a redirect without a target counts as a bad link:
   any other answer from Google (429, 5xx, a consent page) or a network or
   IMS error means "unavailable", which is neither remembered nor stored.

Admins see the result on the admin match page, next to the venue:
"Weather: Kfar Saba (1.2 km)" or "Weather: couldn't find this venue on the
map", or "Weather: can't check right now" when Google or IMS isn't
answering. That way a link that can't be located is noticed before match
day, without blaming a good link for an outage.
The forecast location has no setting of its own.

## Failure handling

Fetching and parsing happen in one domain function that never throws to
the page: on any error it logs once (`console.warn` with the `lid` and
reason) and returns `null`, and the widget is not rendered. The home page
renders the forecast inside a `Suspense` boundary, so a slow IMS never
delays the roster or the answer buttons.

Known limit: a `200` answer from IMS that isn't valid forecast JSON (for
example a maintenance page) is cached by Next's fetch cache like a good
one, so the widget can stay hidden for up to an hour after IMS recovers.
Accepted: avoiding it would mean replacing the shared fetch cache with a
hand-made one, for a rare outage that only hides an advisory card.

## Code shape

- `src/lib/rain.ts`: `rainLevel(slots, thresholds)`, the pure level rules.
- `src/domain/weather.ts`: `listImsLocations(locale)`,
  `locateVenue(url, locale, now)`, and
  `getMatchRainForecast(db, match, locale, now)` (derives and stores the
  location if needed), which returns
  `{ level, chance, peakMm, from, to, locationName, fetchedAt } | null`;
  `from`/`to` are the first and last whole hours actually used.
- `src/lib/time.ts`: `forecastHours(kickoffAt)` and `imsHourKey(at)`, the
  window math (all match-time math lives there).
- `src/components/RainForecast.tsx`: an async server component.
- `src/lib/geo.ts`: `coordsFromMapUrl(url)` (pure parsing),
  `expandShortLink(url)`, `nearestImsLocation(coords, locations)`.
- `src/db/schema.ts` and a new drizzle migration: the
  `matches.weather_location_id` column.
- `src/domain/matches.ts`: a match edit that changes `venueUrl` clears
  `weatherLocationId`.
- Admin match page: the "Weather: …" line.
- `messages/{en,es,he}.json`: a `weather` namespace.

## Testing

- Unit tests for `forecastHours` (on the hour, half past, crossing
  midnight, DST changes) and `rainLevel` (each level boundary,
  thunderstorm override, high chance with 0 mm).
- `getMatchRainForecast` against recorded IMS JSON fixtures, with `fetch`
  stubbed: normal day, day missing, null chance, malformed JSON, timeout.
- `coordsFromMapUrl` with the real venue link, `@lat,lon`, `q=`, Waze
  `ll=`, and links without coordinates; `nearestImsLocation`, including the
  15 km cut-off.
- DB tests: the location is derived and stored on first read; changing
  `venueUrl` clears it; a link that can't be located leaves it `NULL` and
  hides the widget.
- A manual check in the browser for all three locales, including RTL.
