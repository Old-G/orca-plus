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

// C3b: the mock-up's order (blue, green, a warm one, teal); amber stays the owner's ball only.
const LINE_TONES = ['blue', 'green', 'rose', 'ice', 'violet'] as const

/** A line's colour by its place on the screen; the palette tokens keep both themes readable. */
export function hqPlusMetroLineTone(index: number): (typeof LINE_TONES)[number] {
  return LINE_TONES[index % LINE_TONES.length]
}

// C3b (owner 30.11, «как в Артефакте»): the map is drawn as the v3 mock-up draws it — one SVG, a column
// per stage, and per line a trunk from «You» to the lead whose branches fan up and down to the chats.
/** The mock-up's columns, in its 1200-wide viewBox. */
export const HQ_PLUS_METRO_X = {
  you: 58,
  router: 160,
  lead: 290,
  work: 480,
  review: 650,
  merged: 810,
  done: 965,
  state: 1012
} as const
export const HQ_PLUS_METRO_W = 1200
const TOP = 78
const ROW = 46
const LINE_HEAD = 22
const LINE_GAP = 20

export type HqPlusMetroLineBox = {
  /** The line name's baseline sits at y0 + 8. */
  y0: number
  /** Each chat's row. */
  rows: number[]
  /** The trunk's height: the middle of the rows, so branches leave it up and down. */
  trunk: number
}

/** Rows per line → where each line, row and trunk sits; an empty line keeps one row for its note. */
export function hqPlusMetroLayout(rowCounts: readonly number[]): {
  lines: HqPlusMetroLineBox[]
  height: number
} {
  let y = TOP
  const lines = rowCounts.map((count) => {
    const y0 = y
    y += LINE_HEAD
    const rows: number[] = []
    for (let i = 0; i < Math.max(count, 1); i++) {
      rows.push(y)
      y += ROW
    }
    y += LINE_GAP
    return { y0, rows: count > 0 ? rows : [], trunk: (rows[0] + rows.at(-1)!) / 2 }
  })
  return { lines, height: y }
}

const ROLE = /^\s*(?:W|REVIEW|SUB-LEAD|LEAD|Lead)\s*·\s*/
// The brief's tail («… . От лида (LEAD · …)»): only after a full stop or as its own words, so «Fix Lead: x» stays.
const FROM_LEAD = /(?:\.\s*(?:От лида|From the lead|Lead:)|\s+(?:От лида|From the lead)(?=\s|$)).*$/
// A plan's step (C3b, T4, R12) or a ticket (DEV-19183); a plain word is no code.
const CODE = /^(?:[A-Za-zА-Яа-яЁё]{0,4}\d{1,3}[a-zа-я]?|[A-Z]{2,6}-\d{1,6})$/

/**
 * A chat's title → the short code its train carries («W · C3b Metro …» → C3b) and the rest as the row's
 * caption. A title with no code keeps its first word, cut to 6 letters.
 */
export function hqPlusMetroCode(title: string): { code: string; caption: string } {
  const bare = title.replace(ROLE, '').replace(FROM_LEAD, '').trim()
  const [first = '', ...rest] = bare.split(/\s+/)
  const word = first.replace(/^[[(«"']+|[\])»"'.:,]+$/g, '')
  if (CODE.test(word)) {
    return { code: word, caption: rest.join(' ') || bare }
  }
  return { code: Array.from(word).slice(0, 6).join('') || '·', caption: bare }
}

/** A line's name without its role prefix («LEAD · Orca+ вид сверху» → «Orca+ вид сверху»). */
export function hqPlusMetroLineName(title: string): string {
  return title.replace(ROLE, '').trim()
}
