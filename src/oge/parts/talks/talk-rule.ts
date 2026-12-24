import { hqDmTopicBreak } from '../../../shared/hq-dm-burst-topic'
import { hqDmCloses } from '../../../shared/hq-dm-noise'
import { hqDmStillOpen } from '../../../shared/hq-dm-open-question'
import { hqRouterRefs } from '../../../shared/hq-router-refs'
import { hqRouterTopicWords } from '../../../shared/hq-router-topic-match'
import { hqCutVoice } from '../../../shared/hq-voice-message'
import { asks } from './ask-words'

/** A line joins its talk while no more than this has passed since the line next to it (ms): at the top of
 *  a DM, inside one thread, and between two threads of one DM. Wider ones hide requests. */
const TOP_GAP_MS = 10 * 60_000
const THREAD_GAP_MS = 30 * 60_000
const ACROSS_GAP_MS = 60_000
/** No change of matter is looked for within this: lines typed in one breath at the top of a DM, and a
 *  thread, which itself says it is one matter, for half its time. */
const BREATH_MS = 60_000
const THREAD_BREATH_MS = THREAD_GAP_MS / 2
/** Topic words that make a subject: an ask shows it sooner than a remark. */
const ASK_WORDS = 4
const SAID_WORDS = 6
const BY_THE_WAY = /^(?:\S+\s+){0,3}(?:кстати|btw)(?=$|[^\p{L}])/iu
/** Nothing further away than this can be the same talk. */
export const TALK_GAP_MS = THREAD_GAP_MS

export type TalkLine = {
  channel: string
  ts: string
  /** The thread it was written in; null at the top level. */
  root: string | null
  at: number
  text: string
  /** Files and links it carries. */
  attached: number
}
export type Talk = { id: string; lines: readonly TalkLine[] }

/** `ask`: words of a request. `said`: anything else worth showing. `quiet`: it asks for nothing. */
export type TalkLineKind = 'ask' | 'said' | 'quiet'

export type OwnLine = { ts: string; at: number; root: string | null; text: string }

// Why: every top-level message of a channel is a thread of its own; in a DM the top level is one place.
const place = (line: TalkLine): string =>
  line.root ?? (line.channel.startsWith('D') ? 'top' : line.ts)

/** One explicit thread: both were written in it, or one opened it. */
const sameThread = (known: TalkLine, line: TalkLine): boolean =>
  known.root === null ? known.ts === line.root : known.root === (line.root ?? line.ts)

const samePlace = (known: TalkLine, line: TalkLine): boolean =>
  sameThread(known, line) || place(known) === place(line)

/** The lines of a talk joined to this one by their place, one through another. What a talk took from other
 *  threads only because it was the same minute is not among them. */
export function ofOnePlace<T extends TalkLine>(lines: readonly T[], line: T): T[] {
  const reached = [line]
  for (const from of reached) {
    reached.push(...lines.filter((one) => !reached.includes(one) && samePlace(one, from)))
  }
  return lines.filter((one) => reached.includes(one))
}

/** 0 for a talk that already has lines where this one was written: it goes before a nearer one elsewhere. */
const away = (talk: Talk, line: TalkLine): 0 | 1 =>
  talk.lines.some((known) => samePlace(known, line)) ? 0 : 1

const apart = (known: TalkLine, line: TalkLine): number => Math.abs(line.at - known.at)

function within(talk: Talk, line: TalkLine): boolean {
  const near = (gap: number): boolean => distance(talk, line) <= gap
  return (
    talk.lines.some((known) => sameThread(known, line) && apart(known, line) <= THREAD_GAP_MS) ||
    (near(TOP_GAP_MS) && away(talk, line) === 0) ||
    (near(ACROSS_GAP_MS) && line.channel.startsWith('D'))
  )
}

/** Tasks, tasks named by a ClickUp link alone, and MRs: ids of different kinds never contradict. */
function refs(text: string): string[][] {
  const { tasks, mrs } = hqRouterRefs(text)
  const links = Array.from(
    text.matchAll(/clickup\.com\/t\/(?:\d+\/)?([a-z0-9-]+)/gi),
    (hit) => hit[1]!
  )
  return [tasks, links.filter((id) => !/^DEV-/i.test(id)), mrs]
}

function against(talk: Talk, line: TalkLine): 'same' | 'other' | 'silent' {
  const known = refs(talk.lines.map((one) => one.text).join('\n'))
  const named = refs(line.text)
  if (named.some((ids, i) => known[i]!.length > 0 && ids.some((id) => !known[i]!.includes(id)))) {
    return 'other'
  }
  return named.some((ids, i) => ids.some((id) => known[i]!.includes(id))) ? 'same' : 'silent'
}

/** «Separately, …». With nothing said before it, this words check is all `hqDmTopicBreak` has to go on. */
const startsAnew = (text: string): boolean => hqDmTopicBreak('', text)

function distance(talk: Talk, line: TalkLine): number {
  return Math.min(...talk.lines.map((known) => apart(known, line)))
}

const ACK =
  /^(?:(?:тоже|очень|оч)\s+)?(?:круто|супер|отлично|класс|хорошо|ладно|ок|окей|да|нет|ага|угу|понял[аи]?|понятно|ясно|спасибо|ok|okay|yes|no|great|thanks|sure)(?=$|[^\p{L}])[^\p{L}\p{N}]*/iu

/** Topic words of the line and how many of them the talk has already used. */
function subject(talk: Talk, text: string): { own: number; shared: number } {
  let said = text.trim()
  while (ACK.test(said)) {
    said = said.replace(ACK, '')
  }
  const known = hqRouterTopicWords(talk.lines.map((one) => one.text).join('\n'))
  const own = [...hqRouterTopicWords(said)]
  return { own: own.length, shared: own.filter((word) => known.has(word)).length }
}

/** One word in twenty is a coincidence. */
const unrelated = ({ own, shared }: { own: number; shared: number }): boolean => shared * 20 <= own

/** The author went on to another matter without saying so. Only in a DM: a thread of a channel is about one.
 *  Doubt makes a card of its own; a line with no subject yet stays, and so does what follows a bare «Hi». */
function anotherMatter(talk: Talk, line: TalkLine): boolean {
  const words = subject(talk, line.text)
  const greeting = talk.lines.every((one) => !one.attached && !hqRouterTopicWords(one.text).size)
  if (!line.channel.startsWith('D') || greeting || !unrelated(words)) {
    return false
  }
  const ask = asks(line.text)
  if (ask && BY_THE_WAY.test(line.text)) {
    return true
  }
  if (talk.lines.some((known) => sameThread(known, line))) {
    return ask && !ACK.test(line.text.trim()) && distance(talk, line) > THREAD_BREATH_MS
  }
  return distance(talk, line) > BREATH_MS && words.own >= (ask ? ASK_WORDS : SAID_WORDS)
}

/** The talk of this author in this channel the line belongs to; null: it starts its own. The nearest one of
 *  its own place, else of the minute, unless the line names another task or MR, says «separately», or goes on to another matter. */
export function pickTalk<T extends Talk>(talks: readonly T[], line: TalkLine): T | null {
  if (startsAnew(line.text)) {
    return null
  }
  const near = talks
    .filter((talk) => {
      const head = talk.lines.reduce((first, known) => (known.at < first.at ? known : first))
      return within(talk, line) && !(line.at < head.at && startsAnew(head.text))
    })
    .sort((a, b) => away(a, line) - away(b, line) || distance(a, line) - distance(b, line))
  const named = near.find((talk) => against(talk, line) === 'same')
  if (named) {
    return named
  }
  const last = near[0]
  if (!last || against(last, line) === 'other') {
    return null
  }
  // Back to a matter from before the last one: two words of it, for one may be chance.
  const back =
    unrelated(subject(last, line.text)) &&
    near.slice(1).find((talk) => {
      const words = subject(talk, line.text)
      return words.shared >= 2 && !unrelated(words) && against(talk, line) !== 'other'
    })
  return back || (anotherMatter(last, line) ? null : last)
}

/** `ours`: what we wrote in this channel before it, as far as known. A «yes» with no known question of
 *  ours is shown: a lost answer costs more than an extra line. `asked`: `channel|ts` of the lines an open
 *  waiting asked with; they expect an answer whatever they say. */
export function lineKind(
  line: TalkLine,
  ours: readonly OwnLine[],
  asked: ReadonlySet<string>
): TalkLineKind {
  const { text } = line
  if (line.attached > 0 || asks(text)) {
    return 'ask'
  }
  if (!text.trim() || hqCutVoice(text) || !hqDmCloses(text)) {
    return 'said'
  }
  const draft = {
    channel: line.channel,
    ts: line.ts,
    threadTs: line.root,
    authorSlackId: null,
    author: '',
    venue: 'dm' as const,
    text,
    links: [],
    files: [],
    at: line.at
  }
  const talk = ours.map((own) => ({ ...own, mine: true }))
  return hqDmStillOpen([draft], talk, () => asked) ? 'said' : 'quiet'
}
