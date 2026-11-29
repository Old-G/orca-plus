// Custom build (B5, owner 29.11 «Метро»): the Metro view's model — a lead's work is a line, each chat
// of it a station row, and the ball sits with whoever makes the next step (yellow when it is the owner's).
// Facts only: the stage comes from the chat's role and its own last report, never a guess from its name.
import type { HqChatGroup } from '../hq/hq-chat-list'

export const HQ_PLUS_METRO_STAGES = ['work', 'review', 'merged', 'done'] as const
export type HqPlusMetroStage = (typeof HQ_PLUS_METRO_STAGES)[number]

/** Who makes the next step: the owner, the lead, the chat itself, a person we wait on, or nobody. */
export type HqPlusMetroHolder = 'you' | 'lead' | 'chat' | 'person' | 'none'

/** The report's first word, as the lead skill's three statuses write it. */
export type HqPlusMetroReport = 'done' | 'needs' | 'blocked' | null

export type HqPlusMetroStop = {
  stage: HqPlusMetroStage
  holder: HqPlusMetroHolder
  report: HqPlusMetroReport
  /** The ball has not moved for over 30 minutes while it waits on someone. */
  late: boolean
}

export const HQ_PLUS_METRO_LATE_MS = 30 * 60_000

const SHIPPED = /выкачен|выкатил|shipped|deployed/i
// Why no \b: it is ASCII-only in JS, so it never matches before a Cyrillic word.
const MERGED = /влит|влил|merged|смержен/i

// «Не выкачено: …», «Не влито», «not merged» — the line says it did not happen.
const NEGATED = /(^|[\s:—-])(не|not)\s+(выкачен|выкатил|влит|влил|смержен|shipped|deployed|merged)/i

export function hqPlusMetroReport(line: string | null): HqPlusMetroReport {
  const head = (line ?? '').trim().toUpperCase()
  if (head.startsWith('DONE')) {
    return 'done'
  }
  if (head.startsWith('NEEDS DECISION')) {
    return 'needs'
  }
  if (head.startsWith('BLOCKED')) {
    return 'blocked'
  }
  return null
}

export function hqPlusMetroStop({
  title,
  group,
  report,
  mr,
  waitsOnPerson,
  sortAt,
  now
}: {
  title: string
  group: HqChatGroup
  /** The chat's last report, first line. */
  report: string | null
  /** The MR its reply names. */
  mr: string | null
  waitsOnPerson: boolean
  sortAt: number | null
  now: number
}): HqPlusMetroStop {
  const status = hqPlusMetroReport(report)
  const text = report ?? ''
  const negated = NEGATED.test(text)
  const stage: HqPlusMetroStage =
    !negated && SHIPPED.test(text)
      ? 'done'
      : !negated && MERGED.test(text)
        ? 'merged'
        : status === 'done'
          ? 'done'
          : /^\s*REVIEW\b/i.test(title) || mr
            ? 'review'
            : 'work'
  const holder: HqPlusMetroHolder =
    group === 'needs'
      ? 'you'
      : group === 'working'
        ? 'chat'
        : waitsOnPerson
          ? 'person'
          : status
            ? 'lead'
            : 'none'
  const waits = holder === 'you' || holder === 'lead' || holder === 'person'
  return {
    stage,
    holder,
    report: status,
    late: waits && sortAt !== null && now - sortAt > HQ_PLUS_METRO_LATE_MS
  }
}

/** Where on the row the ball is drawn: the owner's and the lead's columns, or the chat's station. */
export type HqPlusMetroColumn = 'you' | 'lead' | HqPlusMetroStage | 'state'

export function hqPlusMetroBallColumn(stop: HqPlusMetroStop): HqPlusMetroColumn | null {
  switch (stop.holder) {
    case 'you':
      return 'you'
    case 'lead':
      return 'lead'
    case 'chat':
      return stop.stage
    case 'person':
      return 'state'
    default:
      return null
  }
}

const LINE_TONES = ['blue', 'violet', 'green', 'rose', 'amber'] as const

/** A line's colour by its place on the screen; the palette tokens keep both themes readable. */
export function hqPlusMetroLineTone(index: number): (typeof LINE_TONES)[number] {
  return LINE_TONES[index % LINE_TONES.length]
}
