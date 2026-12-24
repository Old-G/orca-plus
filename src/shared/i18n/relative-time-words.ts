import { relativeWordFitsCalendar } from '../time-format/relative-word-calendar-fit'

const cached = new Map<'auto' | 'always', { locale: string; formatter: Intl.RelativeTimeFormat }>()

/** One formatter per style, kept until the language changes. */
export function relativeTimeFormatter(
  locale: string,
  numeric: 'auto' | 'always' = 'auto'
): Intl.RelativeTimeFormat {
  let entry = cached.get(numeric)
  if (entry?.locale !== locale) {
    entry = { locale, formatter: new Intl.RelativeTimeFormat(locale, { numeric }) }
    cached.set(numeric, entry)
  }
  return entry.formatter
}

// Rolls days up into months and years so an old date reads "3 months ago", not "95 days ago".
export function relativeTimeWords(
  diffMs: number,
  locale: string,
  now: number = Date.now()
): string {
  const formatter = relativeTimeFormatter(locale)
  // "yesterday" and "last month" only when the calendar agrees, else "1 day ago" and "1 month ago".
  const formatDate = (value: number, unit: 'day' | 'month' | 'year'): string =>
    relativeWordFitsCalendar(now + diffMs, now, value, unit)
      ? formatter.format(value, unit)
      : relativeTimeFormatter(locale, 'always').format(value, unit)
  const diffMinutes = Math.round(diffMs / 60_000)
  if (Math.abs(diffMinutes) < 60) {
    return formatter.format(diffMinutes, 'minute')
  }
  const diffHours = Math.round(diffMinutes / 60)
  if (Math.abs(diffHours) < 24) {
    return formatter.format(diffHours, 'hour')
  }
  const diffDays = Math.round(diffHours / 24)
  if (Math.abs(diffDays) < 30) {
    return formatDate(diffDays, 'day')
  }
  const diffMonths = Math.round(diffDays / 30)
  if (Math.abs(diffMonths) < 12) {
    return formatDate(diffMonths, 'month')
  }
  return formatDate(Math.round(diffDays / 365), 'year')
}
