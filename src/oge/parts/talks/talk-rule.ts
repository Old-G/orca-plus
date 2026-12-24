import { hqDmQuestion, hqDmRequest, hqDmTopicBreak } from '../../../shared/hq-dm-burst-topic'
import { ACTION_CUE, hqDmCloses } from '../../../shared/hq-dm-noise'
import { hqDmStillOpen } from '../../../shared/hq-dm-open-question'
import { hqLoopAsk } from '../../../shared/hq-open-loop-text'
import { hqRouterRefs } from '../../../shared/hq-router-refs'
import { hqCutVoice } from '../../../shared/hq-voice-message'

/** A line joins its talk while no more than this has passed since the line next to it (ms). */
export const TALK_GAP_MS = 10 * 60_000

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

function samePlace(talk: Talk, line: TalkLine): boolean {
  return talk.lines.some(
    (known) => place(known) === place(line) || known.ts === line.root || known.root === line.ts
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
  return Math.min(...talk.lines.map((known) => Math.abs(line.at - known.at)))
}

/** The talk of this author in this channel the line belongs to; null: it starts its own. Only an explicit
 *  sign parts them: another task, another MR, «separately». No shared words is not one. */
export function pickTalk<T extends Talk>(talks: readonly T[], line: TalkLine): T | null {
  if (startsAnew(line.text)) {
    return null
  }
  const near = talks
    .filter((talk) => {
      const head = talk.lines.reduce((first, known) => (known.at < first.at ? known : first))
      return (
        distance(talk, line) <= TALK_GAP_MS &&
        samePlace(talk, line) &&
        !(line.at < head.at && startsAnew(head.text))
      )
    })
    .sort((a, b) => distance(a, line) - distance(b, line))
  const named = near.find((talk) => against(talk, line) === 'same')
  if (named) {
    return named
  }
  const last = near[0]
  return last && against(last, line) !== 'other' ? last : null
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
  if (
    line.attached > 0 ||
    hqDmQuestion(text) ||
    hqDmRequest(text) ||
    ACTION_CUE.test(text.toLowerCase()) ||
    hqLoopAsk(text) !== null
  ) {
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
