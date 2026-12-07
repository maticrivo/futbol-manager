import { DateTime } from 'luxon'

export const TZ = 'Asia/Jerusalem'

export function weekSchedule(matchDate: string, kickoffTime: string = '20:00'): {
  kickoffAt: Date
  signupOpensAt: Date
  guestPhaseAt: Date
  lockAt: Date
} {
  const matchDateTime = DateTime.fromISO(matchDate, { zone: TZ }).startOf('day')
  const [hours, minutes] = kickoffTime.split(':').map(Number)

  const kickoffAt = matchDateTime.set({ hour: hours, minute: minutes }).toJSDate()
  const lockAt = matchDateTime.set({ hour: 14, minute: 0 }).toJSDate()
  // guestPhaseAt: 1 day earlier at 14:00
  const guestPhaseAt = matchDateTime.minus({ days: 1 }).set({ hour: 14, minute: 0 }).toJSDate()
  // signupOpensAt: 4 days earlier (which is Friday 09:00 if match is Tuesday) at 09:00
  const signupOpensAt = matchDateTime.minus({ days: 4 }).set({ hour: 9, minute: 0 }).toJSDate()

  return {
    kickoffAt,
    signupOpensAt,
    guestPhaseAt,
    lockAt,
  }
}

export function billingMonthOf(date: Date): string {
  return DateTime.fromJSDate(date, { zone: TZ }).toFormat('yyyy-MM')
}

export function formatMatchDate(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: TZ,
  }).format(date)
}

/** Full-history dates need the year; the upcoming list only spans weeks. */
export function formatMatchHistoryDate(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: TZ,
  }).format(date)
}

export function formatMoney(agorot: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'ILS',
  }).format(agorot / 100)
}

export function formatTime(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(date)
}

/**
 * The whole hours a match forecast covers, in Israel time: from one hour before kickoff to two
 * hours after it, rounded outward. For a 20:00 kickoff: 19:00, 20:00, 21:00 and 22:00.
 */
export function forecastHours(kickoffAt: Date): Date[] {
  const kickoff = DateTime.fromJSDate(kickoffAt, { zone: TZ })
  const first = kickoff.minus({ hours: 1 }).startOf('hour')
  const end = kickoff.plus({ hours: 2 })
  const last = end.equals(end.startOf('hour')) ? end : end.startOf('hour').plus({ hours: 1 })
  const hours: Date[] = []
  for (let at = first; at <= last; at = at.plus({ hours: 1 })) hours.push(at.toJSDate())
  return hours
}

/** The IMS hourly forecast key for an instant: Israel date and "HH:00". */
export function imsHourKey(at: Date): { date: string; hour: string } {
  const local = DateTime.fromJSDate(at, { zone: TZ })
  return { date: local.toISODate()!, hour: local.toFormat('HH:00') }
}
