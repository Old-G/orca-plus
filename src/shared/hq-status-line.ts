// Custom build (hq-status-line, owner 27.12): what a silent chat says of itself on the Board and in
// Headquarters: the check it promised is overdue, or it still waits. One rule for the Mac and the phone.
// Why: \uXXXX keeps the orcad server bundle ASCII.
import { hqClosingVerdict, hqSaysWaiting } from './hq-closing-line'
import { leadSummaryBlock } from './agent-session/requests/lead-summary-pin'
import { CAN_CLOSE_LINE, KEEP_OPEN_ANY } from './hq-closing-words'
import { markdownCodeFenceRanges } from './markdown/markdown-html-comment-guard'

const MIN = 60_000
const HOUR = 60 * MIN
/** A silent chat speaks this long after its answer, or after the owner's last look at it. */
export const HQ_SILENT_AFTER_MS = 30 * MIN
/** Why: the chat's own alarm needs a moment to start its turn. */
const CHECK_GRACE_MS = MIN
const LAST_LINES = 3

export type HqStatusKind = 'overdue' | 'quiet'
/** `text`: the promise that passed, or what the chat waits for; empty when it does not say. */
export type HqStatusLine = { kind: HqStatusKind; text: string }

export type HqSaid = {
  waitsFor: string | null
  /** When the chat said it would check, by this computer's clock. */
  checkAt: number | null
  checkText: string | null
}
export const HQ_SAID_NOTHING: HqSaid = { waitsFor: null, checkAt: null, checkText: null }

/**
 * Custom build (hq-plus-chat-waiting, owner 02.11): what a chat said it waits for at the end of its last
 * turn. Null when its last words do not ask to stay open; «waiting» when they do not say for what.
 */
export function hqWaitingFor(text: string | null | undefined): string | null {
  const lines = (text ?? '')
    .split('\n')
    .map((line) => line.replace(/[*_`]/g, '').trim())
    .filter(Boolean)
  const said = lines
    .slice(-LAST_LINES)
    .toReversed()
    .find((line) => KEEP_OPEN_ANY.test(line))
  if (!said) {
    return null
  }
  return (
    afterKeepOpen(said)
      .replace(/[.!]\s*$/, '')
      .trim() || 'waiting'
  )
}

function afterKeepOpen(line: string): string {
  const found = KEEP_OPEN_ANY.exec(line)
  return found
    ? line.slice(found.index + found[0].length).replace(/^\s*[:,\u2014\u2013-]\s*/, '')
    : line
}

const word = (words: string): RegExp => new RegExp(`(?<!\\p{L})(?:${words})(?!\\p{L})`, 'iu')
const stem = (stems: string): RegExp => new RegExp(`(?<!\\p{L})(?:${stems})`, 'iu')
/** The chat's own promise; a time just gone by still counts for it. */
const WILL = word('\u043f\u0440\u043e\u0432\u0435\u0440\u044e|will check|check at')
const PLANNED = word(
  '\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0430|\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0443|\u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0438|\u043f\u0440\u043e\u0432\u0435\u0440\u043e\u043a|\u0431\u0443\u0434\u0438\u043b\u044c\u043d\u0438\u043a|\u0436\u0434\u0443'
)
const NOT_PLANNED = stem(
  '\u0441\u043d\u044f\u043b|\u0441\u043d\u044f\u0442|\u043e\u0442\u043c\u0435\u043d|\u043f\u0440\u043e\u0448[\u0435\u0451]\u043b|\u043f\u0440\u043e\u0448\u043b|\u0431\u044b\u043b|\u043d\u0435 (?:\u0436\u0434\u0443|\u043f\u0440\u043e\u0432\u0435\u0440\u044e|\u043d\u0443\u0436)'
)
const NO_CHECK = stem(
  '\u043f\u0440\u043e\u0432\u0435\u0440(?:\u043a\u0430|\u043a\u0438|\u043a\u0443|\u043e\u043a)(?!\\p{L})(?:\\s+(?!\u0435\u0441\u043b\u0438|\u043f\u043e\u043a\u0430)\\S+){0,3}\\s+\u043d\u0435 \u0431\u0443\u0434|(?:\u0431\u0443\u0434\u0438\u043b\u044c\u043d\u0438\u043a|\u043f\u0440\u043e\u0432\u0435\u0440(?:\u043a\u0430|\u043a\u0438|\u043a\u0443|\u043e\u043a))(?!\\p{L})(?:\\s+(?!\u0435\u0441\u043b\u0438|\u043f\u043e\u043a\u0430)\\S+){0,3}\\s+\u043d\u0435 (?:\u0441\u0442\u0430\u0432|\u0434\u0435\u043b\u0430)|\u043d\u0435 (?:\u0441\u0442\u0430\u0432|\u0434\u0435\u043b\u0430)\\p{L}*\\s+(?:\u0431\u0443\u0434\u0438\u043b\u044c\u043d\u0438\u043a|\u043f\u0440\u043e\u0432\u0435\u0440)|\u0431\u0435\u0437 (?:\u043f\u0440\u043e\u0432\u0435\u0440|\u0431\u0443\u0434\u0438\u043b\u044c\u043d\u0438\u043a)'
)
// Why a list of words between: in "not merged, check at 15:00" the check still stands.
const NO_CHECK_EN = word(
  "(?:won['\u2019]?t|don['\u2019]?t|can['\u2019]?t|cannot|not|never|no|no longer|without|skip(?:ped|ping|s)?|cancel(?:l?ed|l?ing|s)?)(?:\\s+(?:longer|need|going|be|have|to|do|doing|for|a|an|any|the|my|more|further|next|follow-?up))*\\s+check"
)
const CHECK_OFF_EN = word(
  "check at\\s+[\\d:]+(?:\\s*[ap]m)?(?:\\s+(?:utc|gmt|msk))?\\s+(?:(?:is|was|has been|got)\\s+)?(?:cancell?ed|called off|off|skipped|no longer|not (?:needed|required|happening|going)|isn['\u2019]?t|won['\u2019]?t|was|passed|ran|failed)"
)
// Why no date: which day it means cannot be told for sure.
const REPEATS = stem(
  '\u0435\u0436\u0435\u0434\u043d\u0435\u0432\u043d|\u043a\u0430\u0436\u0434|\u043f\u043e\u043d\u0435\u0434\u0435\u043b\u044c\u043d\u0438\u043a|\u0432\u0442\u043e\u0440\u043d\u0438\u043a|\u0441\u0440\u0435\u0434[\u0430\u0443\u044b](?!\\p{L})|\u0447\u0435\u0442\u0432\u0435\u0440\u0433|\u043f\u044f\u0442\u043d\u0438\u0446|\u0441\u0443\u0431\u0431\u043e\u0442|\u0432\u043e\u0441\u043a\u0440\u0435\u0441\u0435\u043d|every|daily|(?:mon|tues|wednes|thurs|fri|satur|sun)day'
)
const MONTHS = [
  '\u044f\u043d\u0432\u0430\u0440',
  '\u0444\u0435\u0432\u0440\u0430\u043b',
  '\u043c\u0430\u0440\u0442',
  '\u0430\u043f\u0440\u0435\u043b',
  '\u043c\u0430[\u044f\u0439](?!\\p{L})',
  '\u0438\u044e\u043d',
  '\u0438\u044e\u043b',
  '\u0430\u0432\u0433\u0443\u0441\u0442',
  '\u0441\u0435\u043d\u0442\u044f\u0431\u0440',
  '\u043e\u043a\u0442\u044f\u0431\u0440',
  '\u043d\u043e\u044f\u0431\u0440',
  '\u0434\u0435\u043a\u0430\u0431\u0440'
]
const DAY_MONTH = new RegExp(
  `(?<!\\d)(\\d{1,2})\\s+(?:${MONTHS.map((name) => `(${name})`).join('|')})`,
  'iu'
)
const DAY_DOT_MONTH = /(?<![\d.:])(\d{1,2})\.(\d{2})(?![\d:])/
const CLOCK = '([01]?\\d|2[0-3]):([0-5]\\d)(?![\\d:])'
const TIME = new RegExp(
  `(?<![\\d:.+]|(?:UTC|GMT)\\s?[\u2212-])(?:${CLOCK}\\s*[\u2013\u2014-]\\s*)?${CLOCK}`,
  'giu'
)
const HALF_DAY =
  /^\s*(?:(am|\u0443\u0442\u0440\u0430)|(pm|\u0432\u0435\u0447\u0435\u0440\u0430)|(\u0434\u043d\u044f)|(\u043d\u043e\u0447\u0438))(?!\p{L})/iu
const ZONE =
  /^\s*(?:\u043f\u043e\s+)?(?:(\u043c\u0441\u043a|msk|\u043c\u043e\u0441\u043a\u0432\u0435|\u043c\u043e\u0441\u043a\u043e\u0432\u0441\u043a\u043e\u043c\u0443 \u0432\u0440\u0435\u043c\u0435\u043d\u0438|moscow time)|utc|gmt|z)(?!\p{L})(?:\s?([+\u2212-])(\d{1,2})(?::?([0-5]\d))?(?!\d))?/iu
const BARE_OFFSET = /^([+\u2212])(\d{2}):?([0-5]\d)(?!\d)/u
/** A zone that is named but not one we can count: a short name like IST means several. */
const OTHER_ZONE =
  /^\s*(?:[A-Z]{1,4}T(?![\p{L}\d])|[A-Z]\p{L}+\/[A-Z]|(?!Local|Your|My)[A-Z]\p{L}+(?:\s[A-Z]\p{L}+)?\s+time(?!\p{L})|\u043f\u043e\s+[\u0410-\u042f\u0401]\p{Ll}|\u043f\u043e\s+(?!\u043c\u0435\u0441\u0442\u043d|\u043d\u0430\u0448|\u0442\u0432\u043e|\u043c\u043e)\p{L}+\s+\u0432\u0440\u0435\u043c\u0435\u043d\u0438)/u
const CLAUSE_ENDS = /[,;()]|\s\u2014\s|[.!?\u2026](?=\s|$)/

type Day = { offset: number } | { month: number; date: number } | null

function dayOf(clause: string): Day {
  const named = DAY_MONTH.exec(clause)
  if (named) {
    return { month: named.slice(2).findIndex(Boolean), date: Number(named[1]) }
  }
  const dotted = DAY_DOT_MONTH.exec(clause)
  if (dotted && Number(dotted[2]) >= 1 && Number(dotted[2]) <= 12) {
    return { month: Number(dotted[2]) - 1, date: Number(dotted[1]) }
  }
  if (word('\u043f\u043e\u0441\u043b\u0435\u0437\u0430\u0432\u0442\u0440\u0430').test(clause)) {
    return { offset: 2 }
  }
  if (word('\u0437\u0430\u0432\u0442\u0440\u0430|tomorrow').test(clause)) {
    return { offset: 1 }
  }
  return word('\u0441\u0435\u0433\u043e\u0434\u043d\u044f|today').test(clause)
    ? { offset: 0 }
    : null
}

type Clock = {
  hour: number
  minute: number
  /** Minutes ahead of UTC; null for this computer's own time. */
  zone: number | null
}

const MOSCOW = 180
const MAX_OFFSET_HOURS = 14

function offsetOf(sign: string | undefined, hours = '0', minutes = '0'): number {
  const ahead = Number(hours) > MAX_OFFSET_HOURS ? 0 : Number(hours) * 60 + Number(minutes)
  return sign === '+' ? ahead : -ahead
}

/** A clock with what is written right after it; null when that names a zone we cannot count. */
function clockOf(hour: number, minute: number, after: string): Clock | null {
  const half = HALF_DAY.exec(after)
  const rest = half ? after.slice(half[0].length) : after
  const [, morning, evening, day, night] = half ?? []
  if (hour === 12 && (morning || night)) {
    hour = 0
  } else if (hour < 12 && (evening || (day && hour < 7) || (night && hour > 8))) {
    hour += 12
  }
  const zone = ZONE.exec(rest)
  if (zone) {
    return { hour, minute, zone: (zone[1] ? MOSCOW : 0) + offsetOf(zone[2], zone[3], zone[4]) }
  }
  const bare = BARE_OFFSET.exec(rest)
  if (bare) {
    return { hour, minute, zone: offsetOf(bare[1], bare[2], bare[3]) }
  }
  return OTHER_ZONE.test(rest) ? null : { hour, minute, zone: null }
}

/** The moment `hour:minute` means in an answer given at `saidAt`; null when it is not a coming one. */
function momentOf(
  { hour, minute, zone }: Clock,
  day: Day,
  saidAt: number,
  justGone: boolean
): number | null {
  const local = new Date(zone === null ? saidAt : saidAt + zone * MIN)
  const [year, month, date] =
    zone === null
      ? [local.getFullYear(), local.getMonth(), local.getDate()]
      : [local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()]
  const on = (y: number, m: number, d: number): number =>
    zone === null
      ? new Date(y, m, d, hour, minute).getTime()
      : Date.UTC(y, m, d, hour, minute) - zone * MIN
  const comes = (at: number): boolean => at > saidAt || (justGone && saidAt - at <= HOUR)
  if (day && 'month' in day) {
    const at = on(year, day.month, day.date)
    // Said in December of a day in January.
    const near = saidAt - at > 180 * 24 * HOUR ? on(year + 1, day.month, day.date) : at
    return comes(near) ? near : null
  }
  const at = on(year, month, date + (day?.offset ?? 0))
  if (comes(at)) {
    return at
  }
  const next = on(year, month, date + 1)
  return !day && next - saidAt <= 12 * HOUR ? next : null
}

/** The answer's lines in its own words: no code blocks and no quotes. */
function ownLines(text: string): string[] {
  let prose = ''
  let from = 0
  for (const [start, end] of markdownCodeFenceRanges(text)) {
    prose += `${text.slice(from, start)}\n`
    from = end
  }
  return (prose + text.slice(from))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('>'))
}

// Marks (private-use characters) of where a time as written ends: later times are not its check's.
const SAME_SENTENCE = '\ue000'
const NEXT_SENTENCE = '\ue001'

/** How much of `after` belongs to the clock before it: half of the day, then the zone. */
function clockTail(after: string): number {
  const half = HALF_DAY.exec(after)?.[0].length ?? 0
  const rest = after.slice(half)
  return half + ((ZONE.exec(rest) ?? OTHER_ZONE.exec(rest))?.[0].length ?? 0)
}

/** Why: a clause ends at a dot or a bracket, and "3:00 p.m. (UTC) is cancelled" is one. */
function wholeTimes(line: string): string {
  return line
    .replace(/(\d\s*[ap])\.\s?m(?:\.|(?!\p{L}))/giu, (all: string, time: string, from: number) => {
      const after = line.slice(from + all.length)
      const goesOn = /^\s*(?:$|[\p{Ll}(,;])/u.test(after) || clockTail(after) > 0
      return `${time}m${goesOn ? '' : NEXT_SENTENCE}`
    })
    .replace(/(:\d\d(?:\s*[ap]m)?)\s*\(([^()]*)\)/giu, (all, time: string, inside: string) => {
      const tail = clockTail(inside)
      return tail > 0
        ? `${time} ${inside.slice(0, tail)}${SAME_SENTENCE}${inside.slice(tail)} `
        : all
    })
}

function lastWords(text: string): string[] {
  return ownLines(text)
    .slice(-LAST_LINES)
    .map((line) =>
      wholeTimes(line.replace(/`[^`]*`|\u00ab[^\u00bb]*\u00bb/g, ' ').replace(/[*_`]/g, ''))
    )
}

function saysNoCheck(sentence: string, clause: string): boolean {
  // Why: the "don't" of "Don't close: I will check at 14:05" is not about the check.
  const said = afterKeepOpen(sentence)
  return (
    [NOT_PLANNED, NO_CHECK, NO_CHECK_EN].some((none) => none.test(said)) ||
    CHECK_OFF_EN.test(clause.replace(NEXT_SENTENCE, ' '))
  )
}

/** The earliest check the chat promised in its last lines. */
function promisedCheck(text: string, saidAt: number): { at: number; text: string } | null {
  let first: { at: number; text: string } | null = null
  for (const part of lastWords(text).flatMap((line) => line.split(CLAUSE_ENDS))) {
    const timed = part.split(SAME_SENTENCE)[0].split(NEXT_SENTENCE)[0]
    const whole = part.replaceAll(SAME_SENTENCE, '')
    const clause = whole.split(NEXT_SENTENCE)[0]
    const will = WILL.test(clause)
    if ((!will && !PLANNED.test(clause)) || saysNoCheck(clause, whole) || REPEATS.test(clause)) {
      continue
    }
    const day = dayOf(clause)
    for (const time of timed.matchAll(TIME)) {
      const after = timed.slice(time.index + time[0].length)
      const clock = clockOf(Number(time[3]), Number(time[4]), after)
      const at = clock && momentOf(clock, day, saidAt, will)
      if (at !== null && (!first || at < first.at)) {
        first = { at, text: afterKeepOpen(clause).trim() }
      }
    }
  }
  return first
}

const DID_MAX = 200

/** Custom build (hq-closed-did, owner 27.12): what a closed chat did, by its answer's first line with words;
 *  null when it only says whether the chat can close. */
export function hqDid(answer: string): string | null {
  for (const raw of ownLines(answer)) {
    // Why a limit: the Markdown pass on one huge line is slow. A lead's title line comes out empty.
    const line = raw.startsWith('|') ? '' : leadSummaryBlock(raw.slice(0, 1_000))
    if (line && !CAN_CLOSE_LINE.test(line) && line.search(KEEP_OPEN_ANY) !== 0) {
      return line.length > DID_MAX ? `${line.slice(0, DID_MAX - 1)}\u2026` : line
    }
  }
  return null
}

/** What a whole answer says of the chat's next step. One that says the chat can close says nothing. */
export function hqSaid(answer: string, finishedAt: number): HqSaid {
  if (hqClosingVerdict(answer) === 'canClose') {
    return HQ_SAID_NOTHING
  }
  const blocked = hqSaysWaiting(answer)
    ? answer.split('\n').find((line) => hqSaysWaiting(line))
    : undefined
  const check = promisedCheck(answer, finishedAt)
  return {
    waitsFor: hqWaitingFor(answer) ?? (blocked?.replace(/[*_`]/g, '').trim() || null),
    checkAt: check?.at ?? null,
    checkText: check?.text ?? null
  }
}

/** Whether an open chat that finished has a line now, and since when. */
export function hqStatusLine({
  said,
  finishedAt,
  seenAt,
  cameAt,
  coordinates,
  now
}: {
  said: HqSaid
  finishedAt: number
  /** When the owner read the answer or opened its line; 0 for never. */
  seenAt: number
  /** When he last came to the chat itself; 0 for never. */
  cameAt: number
  /** Chats it leads are still at work: its silence is not news, a passed check is. */
  coordinates: boolean
  now: number
}): { kind: HqStatusKind; at: number; again?: boolean } | null {
  const looked = Math.max(seenAt, cameAt)
  if (said.checkAt !== null) {
    const at = looked >= said.checkAt ? looked + HQ_SILENT_AFTER_MS : said.checkAt + CHECK_GRACE_MS
    if (at <= now) {
      return { kind: 'overdue', at }
    }
  }
  if (coordinates) {
    return null
  }
  const due = finishedAt + HQ_SILENT_AFTER_MS
  const at = said.waitsFor === null ? due : Math.max(due, looked + HQ_SILENT_AFTER_MS)
  // `again`: he has looked already, and the chat still waits.
  const again = seenAt > 0 || cameAt > due
  return at <= now && !(again && said.waitsFor === null) ? { kind: 'quiet', at, again } : null
}
