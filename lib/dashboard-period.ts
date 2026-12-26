// lib/dashboard-period.ts
//
// The period chosen on the admin dashboard, in whole India days, both ends
// counted. "7d" is today and the 6 days before it.
import { addDays, countDays, indiaDay, indiaDayStart, parseDay, toIndiaClock } from "@/lib/india-time"

export const PERIOD_DAYS: Record<string, number> = { today: 1, "7d": 7, "30d": 30, "3m": 90, "6m": 180, "1y": 365 }
export const DEFAULT_PERIOD = "3m"
const MAX_CUSTOM_DAYS = 3660

export interface Period {
  firstDay: string
  lastDay: string
  days: number
  /** Orders in the period: start <= createdAt < end */
  start: Date
  end: Date
  /** The same number of days just before: previousStart <= createdAt < start */
  previousStart: Date
}

/** null if the request is not a period we know. */
export function parsePeriod(range: string | null, from: string | null, to: string | null, now = new Date()): Period | null {
  let firstDay: string | null
  let lastDay: string | null
  if (range === "custom") {
    firstDay = parseDay(from)
    lastDay = parseDay(to)
    if (!firstDay || !lastDay) return null
    if (firstDay > lastDay) [firstDay, lastDay] = [lastDay, firstDay]
    if (countDays(firstDay, lastDay) > MAX_CUSTOM_DAYS) return null
  } else {
    const days = Object.hasOwn(PERIOD_DAYS, range ?? DEFAULT_PERIOD) ? PERIOD_DAYS[range ?? DEFAULT_PERIOD] : null
    if (!days) return null
    lastDay = indiaDay(now)
    firstDay = addDays(lastDay, 1 - days)
  }
  const days = countDays(firstDay, lastDay)
  return {
    firstDay,
    lastDay,
    days,
    start: indiaDayStart(firstDay),
    end: indiaDayStart(addDays(lastDay, 1)),
    previousStart: indiaDayStart(addDays(firstDay, -days)),
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
type Step = "hour" | "day" | "month"

/**
 * The points of a chart over the period, including the empty ones: hours for
 * one day, days up to about 3 months, then months.
 */
export function chartPoints(period: Period) {
  const step: Step = period.days === 1 ? "hour" : period.days <= 92 ? "day" : "month"
  const points: { key: string; label: string }[] = []
  if (step === "hour") {
    for (let hour = 0; hour < 24; hour++) {
      const key = String(hour).padStart(2, "0")
      points.push({ key, label: `${key}:00` })
    }
  } else if (step === "day") {
    for (let day = period.firstDay; day <= period.lastDay; day = addDays(day, 1)) {
      points.push({ key: day, label: `${day.slice(8)} ${MONTHS[Number(day.slice(5, 7)) - 1]}` })
    }
  } else {
    let [year, month] = period.firstDay.split("-").map(Number)
    const last = period.lastDay.slice(0, 7)
    for (;;) {
      const key = `${year}-${String(month).padStart(2, "0")}`
      if (key > last) break
      points.push({ key, label: `${MONTHS[month - 1]} ${year}` })
      if (++month > 12) [year, month] = [year + 1, 1]
    }
  }
  const keyOf = (date: Date) => {
    const clock = toIndiaClock(date).toISOString()
    return step === "hour" ? clock.slice(11, 13) : step === "day" ? clock.slice(0, 10) : clock.slice(0, 7)
  }
  return { step, points, keyOf }
}
