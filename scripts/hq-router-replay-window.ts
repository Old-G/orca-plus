import { dayBounds } from '../src/shared/hq-router-day-count'

export function replayWindow(day: string, zone = 'Europe/Minsk', before?: string) {
  const [from, end] = dayBounds(day, zone)
  const to = before ? Date.parse(before) : end
  if (before && !/(Z|[+-]\d\d:\d\d)$/.test(before)) {
    throw new Error('--before needs an explicit UTC offset')
  }
  if (!(from < to && to <= end)) {
    throw new Error('Expected an exclusive cutoff within the selected day')
  }
  return { day, zone, from, to }
}

export type ReplayWindow = ReturnType<typeof replayWindow>

// The archive stores local wall time to the second. An ambiguous time is not a reliable observation.
export function archiveTime(value: string, window: ReplayWindow): number | null {
  const match = /^(\d{4}-\d\d-\d\d) (\d\d):(\d\d):(\d\d)$/.exec(value)
  if (!match || match[1] !== window.day) {
    return null
  }
  const [, , h, m, s] = match
  if (+h >= 24 || +m >= 60 || +s >= 60) {
    return null
  }
  const [start, end] = dayBounds(window.day, window.zone)
  const offset = (+h * 3600 + +m * 60 + +s) * 1000
  if (end - start === 86_400_000) {
    return start + offset
  }
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: window.zone,
    timeStyle: 'medium',
    hourCycle: 'h23'
  })
  const possible = [...new Set([start + offset, end - 86_400_000 + offset])].filter(
    (at) => at >= start && at < end && clock.format(at) === value.slice(11)
  )
  return possible.length === 1 ? possible[0] : null
}
