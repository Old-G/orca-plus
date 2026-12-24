let cached: { locale: string; formatter: Intl.RelativeTimeFormat } | null = null

/** One formatter, kept until the language changes. */
export function relativeTimeFormatter(locale: string): Intl.RelativeTimeFormat {
  if (!cached || cached.locale !== locale) {
    cached = { locale, formatter: new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }) }
  }
  return cached.formatter
}

// Rolls days up into months and years so an old date reads "3 months ago", not "95 days ago".
export function relativeTimeWords(diffMs: number, locale: string): string {
  const formatter = relativeTimeFormatter(locale)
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
    return formatter.format(diffDays, 'day')
  }
  const diffMonths = Math.round(diffDays / 30)
  if (Math.abs(diffMonths) < 12) {
    return formatter.format(diffMonths, 'month')
  }
  return formatter.format(Math.round(diffDays / 365), 'year')
}
