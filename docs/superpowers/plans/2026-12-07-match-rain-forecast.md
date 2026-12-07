# Match rain forecast — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show every member a rain level (dry, drizzle, rain, heavy) for the upcoming match's hours, from the IMS forecast point nearest the match's venue.

**Architecture:** `src/lib/geo.ts` turns a venue map link into coordinates and picks the nearest IMS point. `src/lib/rain.ts` holds the pure window and level rules. `src/domain/weather.ts` fetches IMS (Next fetch cache), derives and stores `matches.weather_location_id` lazily, and returns a view model or `null`. `RainForecast` is an async server component under `Suspense` on the home page; the admin match page shows which point the venue resolved to.

**Tech Stack:** Next.js 16 (fetch cache, `cacheComponents` off), React 19, TypeScript, Drizzle ORM (Postgres 17), next-intl, Vitest, luxon.

**Spec:** `docs/superpowers/specs/2026-12-07-match-rain-forecast-design.md`

## Global Constraints

- The forecast point is written only from the match's `venue_url`, and `updateMatch` clears it whenever `venueUrl` is in the patch with a different value. There is no setting and no manual override.
- Nothing in the weather path throws to a page: every failure becomes `null` and a single `console.warn`.
- Tests never touch the network: `fetch` is stubbed with recorded IMS fixtures.
- The migration is forward-only and adds only the nullable column.
- Every new string exists in `en`, `es` and `he`; times and numbers are in `<bdi>`.

## Review Focus

- **Venue and forecast cannot drift:** every write path for `venue_url` (`updateMatch`; `createMatchForDate` inserts with the column `NULL`) leaves `weather_location_id` empty or derived from the current link.
- **Page never blocked or broken by IMS:** `Suspense` around the widget, 8 s timeout, `null` on any error.
- **Level rules** match the spec table, including thunderstorm override and high chance with 0 mm.

## Approved copy

| Key | en | es | he |
|---|---|---|---|
| `weather.title` | Rain forecast | Pronóstico de lluvia | תחזית גשם |
| `weather.level.dry` | No rain expected | No se espera lluvia | לא צפוי גשם |
| `weather.level.drizzle` | Drizzle, you'll barely get wet | Llovizna, casi ni te mojás | טפטוף, בקושי נרטבים |
| `weather.level.rain` | Some rain, still playable | Algo de lluvia, se puede jugar | קצת גשם, אפשר לשחק |
| `weather.level.heavy` | Heavy rain, likely no football | Lluvia fuerte, difícil que se juegue | גשם חזק, כנראה לא נשחק |
| `weather.chance` | Chance of rain {chance}% | Probabilidad de lluvia {chance}% | סיכוי לגשם {chance}% |
| `weather.peak` | up to {mm} mm/h | hasta {mm} mm/h | עד {mm} מ״מ לשעה |
| `weather.source` | IMS forecast · {location} · updated {time} | Pronóstico IMS · {location} · actualizado {time} | תחזית השירות המטאורולוגי · {location} · עודכן {time} |
| `admin.matchWeather.label` | Weather | Clima | מזג אוויר |
| `admin.matchWeather.found` | {location} ({km} km) | {location} ({km} km) | {location} ({km} ק״מ) |
| `admin.matchWeather.notFound` | Couldn't find this venue on the map | No se encontró la cancha en el mapa | לא הצלחנו למצוא את המגרש במפה |

## Tasks

### Task 1: Pure rules (`src/lib/rain.ts`, `src/lib/geo.ts`)

- [ ] `matchWindowSlots(kickoffAt)` → list of `{ date, hour }` in Israel time from `floor(kickoff − 1h)` to `ceil(kickoff + 2h)`.
- [ ] `rainLevel(slots)` → `'dry' | 'drizzle' | 'rain' | 'heavy'` per the spec table; also returns `chance` (max) and `peakMm`.
- [ ] `coordsFromMapUrl(url)`: `!3d!4d`, then `@lat,lon`, then `q=`/`ll=`; validates ranges.
- [ ] `isShortMapLink(url)`, `nearestImsLocation(coords, locations, maxKm = 15)` (equirectangular).
- [ ] Unit tests: `tests/unit/rain.test.ts`, `tests/unit/geo.test.ts`.

### Task 2: Schema

- [ ] `matches.weatherLocationId: smallint('weather_location_id')` (nullable); `npm run db:generate`.
- [ ] `updateMatch`: when `venueUrl` changes, set `weatherLocationId = null`. Test in `tests/domain/matchEdits.test.ts`.

### Task 3: Weather domain (`src/domain/weather.ts`)

- [ ] `imsFetch(path, revalidate)`: browser UA, 8 s `AbortSignal.timeout`, `next: { revalidate }`, JSON shape checks.
- [ ] `resolveMatchLocation(db, match)`: stored id → that location; else expand short link (`redirect: 'manual'`, `Location` header), parse, nearest point, store. Failures memoized in memory for 1 h per link.
- [ ] `getMatchRainForecast(db, match, locale, now)`: location → forecast → window slots → `null` if any slot is missing or has `null` chance → level view model.
- [ ] Tests with fixtures in `tests/fixtures/ims/` (trimmed real responses): normal, stored id reused, venue link change re-derives, day missing, null chance, malformed JSON, fetch rejection.

### Task 4: UI

- [ ] `src/components/RainForecast.tsx` (async server component, renders nothing on `null`).
- [ ] Home page: `<Suspense fallback={null}><RainForecast …/></Suspense>` after `MatchCard`, for phases other than `played`/`cancelled`.
- [ ] Admin match page: "Weather" line next to the venue (`resolveMatchLocation` + distance).
- [ ] Copy in `messages/{en,es,he}.json`.
- [ ] Home page / admin page tests stub `fetch` so they stay offline; add one assertion that the widget renders with a fixture.

### Task 5: Global rain thresholds (added after the first review)

- [ ] `RainThresholds` + `DEFAULT_RAIN_THRESHOLDS` in `src/lib/rain.ts`; `rainLevel(slots, thresholds)`.
- [ ] Settings keys `rainDrizzleChance`, `rainPlayableMm`, `rainHeavyMm` with defaults and validation (playable < heavy, against saved values).
- [ ] `updateSettingsAction` reads them when present; `SettingsForm` gets a "Rain forecast levels" fieldset; copy in `en`, `es`, `he`.
- [ ] `getMatchRainForecast` reads them from `getSettings`.
- [ ] Tests: settings validation, action save/keep, custom thresholds in `rainLevel`, weather uses the saved thresholds.

### Task 6: Review fixes

- [ ] A non-redirect answer from Google is "unavailable", not a bad link; `locateVenue` returns `found | notFound | unavailable` and the admin line shows each.
- [ ] Window math moves to `forecastHours` / `imsHourKey` in `src/lib/time.ts`; the card shows the hours actually used.
- [ ] Blank IMS values count as not forecast; `now` is passed in; the location is stored under `lockMatch`.

### Task 7: Verify

- [ ] `npm run lint`, `npx tsc --noEmit`, `npm test`.
- [ ] Browser check on the dev server (localhost) in en, es, he.
