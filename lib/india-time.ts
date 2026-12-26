// lib/india-time.ts
//
// Calendar days in India, whatever time zone the server or browser runs in.
// A day is written "YYYY-MM-DD". India has no daylight saving, so a fixed
// offset is exact.
export const INDIA_TIME_ZONE = "Asia/Kolkata"

const OFFSET_MS = 5.5 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** A date shifted so its getUTC* methods read as India time. */
export function toIndiaClock(date: Date): Date {
  return new Date(date.getTime() + OFFSET_MS)
}

/** The India day a moment falls on. */
export function indiaDay(date: Date): string {
  return toIndiaClock(date).toISOString().slice(0, 10)
}

/** Midnight in India at the start of that day. */
export function indiaDayStart(day: string): Date {
  return new Date(`${day}T00:00:00.000+05:30`)
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** Days from the first to the last, both counted. */
export function countDays(first: string, last: string): number {
  return Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS) + 1
}

/** The value if it is a real calendar day written YYYY-MM-DD, else null ("2026-02-31" is null). */
export function parseDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value ? null : value
}
