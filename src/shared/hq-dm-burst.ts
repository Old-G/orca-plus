import {
  ACTION_CUE,
  EMOJI_SAYS,
  hqDmCloses,
  hqDmMayClose,
  hqDmRefusal,
  hqIsDmNoise
} from './hq-dm-noise'
import { hqDmStillOpen } from './hq-dm-open-question'
import { hqDmOwnerTalk } from './hq-dm-owner-talk'
import {
  hqDmQuestion,
  hqDmRefConflict,
  hqDmSharesTopic,
  hqDmTopicBreak,
  hqDmUncertain
} from './hq-dm-burst-topic'
import { HQ_INTAKE_TEXT_MAX, hqIntakeKey } from './hq-slack-intake'
import { hqCutVoice, hqUnheardVoice } from './hq-voice-message'
import {
  hqDmParts,
  hqDmThreadKey,
  hqIsDirectDm,
  hqJoinDm,
  type HqDmBurstDraft,
  type HqDmOwnerReply,
  type HqDmTalkLine
} from './hq-dm-burst-parts'

export { hqIsDmNoise } from './hq-dm-noise'
export {
  hqDmThreadKey,
  hqDmReadyAt,
  hqIsDirectDm,
  hqDmParts,
  hqJoinDm,
  type HqDmBurstDraft,
  type HqDmOwnerReply,
  type HqDmTalkLine
} from './hq-dm-burst-parts'

/** Messages of one author in one DM this close together (ms, between consecutive ones) are one burst. */
export const HQ_DM_BURST_GAP_MS = 180000

function addresses(reply: HqDmOwnerReply, burst: HqDmBurstDraft[]): boolean {
  if (
    reply.at <= (burst.at(-1)?.at ?? 0) ||
    !reply.text ||
    hqDmCloses(reply.text) ||
    (EMOJI_SAYS.test(reply.text) && !hqDmRefusal(reply.text)) ||
    hqDmQuestion(reply.text)
  ) {
    return false
  }
  const said = burst.map((line) => line.text).join('\n')
  if (hqDmRefConflict(said, reply.text)) {
    return false
  }
  const linked = burst.some(({ ts }) =>
    reply.text?.includes(`/archives/${burst[0].channel}/p${ts.replace('.', '')}`)
  )
  if (linked || burst.some((line) => line.ts === reply.root)) {
    return true
  }
  return !!reply.root && reply.root === burst[0].threadTs && hqDmSharesTopic(said, reply.text)
}

function subject(line: HqDmBurstDraft): string {
  return [line.text, ...line.links].join('\n')
}

/** A short remark can share the display card without sharing its permission to send. */
export function hqDmNeedsReview(card: HqDmBurstDraft, internalReview = false): boolean {
  if (!internalReview && hqDmUncertain(card.text)) {
    return true
  }
  if (!card.dmParts || !card.threadTs) {
    return false
  }
  const prior: string[] = []
  for (const part of hqDmParts(card)) {
    if (hqIsDmNoise(part.text)) {
      continue
    }
    const next = subject(part)
    if (prior.length && hqDmTopicBreak(prior.join('\n'), next)) {
      return true
    }
    prior.push(next)
  }
  return false
}

function sameThought(
  burst: HqDmBurstDraft[],
  next: HqDmBurstDraft,
  owner: HqDmOwnerReply[]
): boolean {
  const prev = burst.at(-1)
  if (!prev || next.at - (prev.lastAt ?? prev.at) > HQ_DM_BURST_GAP_MS) {
    return false
  }
  if (
    owner.some(
      ({ root, at }) =>
        at > prev.at &&
        at < next.at &&
        (root === prev.threadTs || burst.some((line) => line.ts === root))
    )
  ) {
    return false
  }
  const text = burst.map((line) => line.text).join('\n')
  if (text.length + next.text.length + 1 > HQ_INTAKE_TEXT_MAX) {
    return false
  }
  const prior = burst.filter((line) => !hqIsDmNoise(line.text))
  return (
    !prior.length ||
    hqIsDmNoise(next.text) ||
    !hqDmTopicBreak(prior.map(subject).join('\n'), subject(next), {
      previous: prev.text,
      gapMs: next.at - (prev.lastAt ?? prev.at),
      thread: !!prev.threadTs && !next.files.length && !ACTION_CUE.test(next.text.toLowerCase()),
      source: prior.some((line) => line.links.length > 0 || line.files.length > 0)
    })
  )
}

export type HqDmDropped = 'voice' | 'noise' | 'owner_after' | 'owner_talk'

/** A mark stands alone. Sent members never reappear as independent requests. */
export function hqFoldDmBursts<T extends HqDmBurstDraft>(
  drafts: readonly T[],
  keep: ReadonlySet<string> = new Set(),
  closed: { heads: ReadonlySet<string>; members: ReadonlySet<string> } = {
    heads: new Set(),
    members: new Set()
  },
  /** `channel|ts` of the messages an open waiting asks with. */
  asked: () => ReadonlySet<string> = () => new Set(),
  /** First messages of cards already shown: closing words never take one back. */
  raised: ReadonlySet<string> = new Set(),
  now: number = Infinity
): {
  drafts: T[]
  dropped: { burst: T[]; reason: HqDmDropped }[]
  /** Bursts the owner may still answer himself: no card before `until`. */
  waiting: { burst: T[]; until: number }[]
} {
  const out: T[] = []
  const dropped: { burst: T[]; reason: HqDmDropped }[] = []
  const waiting: { burst: T[]; until: number }[] = []
  const lanes = new Map<string, T[]>()
  const replies = new Map<string, Set<HqDmOwnerReply>>()
  const talks = new Map<string, readonly HqDmTalkLine[]>()
  for (const draft of drafts) {
    const key = hqIntakeKey(draft)
    if (hqIsDirectDm(draft) && draft.talk) {
      talks.set(draft.channel, draft.talk)
    }
    if (hqIsDirectDm(draft) && draft.ownerReplies?.length) {
      const seen = replies.get(draft.channel) ?? new Set()
      for (const reply of draft.ownerReplies) {
        seen.add(reply)
      }
      replies.set(draft.channel, seen)
    }
    if (closed.members.has(key) && !keep.has(key)) {
      continue
    }
    if (!hqIsDirectDm(draft) && !keep.has(key) && hqUnheardVoice(draft)) {
      dropped.push({ burst: [draft], reason: 'voice' })
      continue
    }
    if (!hqIsDirectDm(draft) || keep.has(key) || closed.heads.has(key)) {
      out.push(draft.ownerReplies || draft.talk ? hqJoinDm([draft]) : draft)
      continue
    }
    const lane = `${hqDmThreadKey(draft.channel, draft.threadTs)}|${draft.authorSlackId ?? draft.author}`
    const messages = lanes.get(lane) ?? []
    messages.push(draft)
    lanes.set(lane, messages)
  }
  const byChannel = new Map<string, T[][]>()
  for (const lane of lanes.values()) {
    const owner = [...(replies.get(lane[0].channel) ?? [])]
    const bursts: T[][] = []
    for (const draft of lane.sort((a, b) => a.at - b.at || a.ts.localeCompare(b.ts))) {
      const burst = bursts.at(-1)
      if (burst && sameThought(burst, draft, owner)) {
        burst.push(draft)
      } else {
        bursts.push([draft])
      }
    }
    const saved = byChannel.get(lane[0].channel) ?? []
    saved.push(...bursts)
    byChannel.set(lane[0].channel, saved)
  }
  // An answer in a thread can also name a top-level card. Ambiguous evidence closes neither.
  for (const [channel, bursts] of byChannel) {
    const owner = replies.get(channel) ?? []
    const answered = new Set<T[]>()
    for (const reply of owner) {
      const matches = bursts.filter((burst) => addresses(reply, burst))
      // Why: a bare «no» names no topic, so it may answer any message above it in the thread.
      const unclear =
        hqDmRefusal(reply.text ?? '') &&
        bursts.some(
          (burst) =>
            burst !== matches[0] &&
            !!reply.root &&
            burst[0].threadTs === reply.root &&
            burst[0].at < reply.at &&
            !burst.every((line) => hqDmCloses(line.text) && !line.files.length)
        )
      if (matches.length === 1 && !unclear) {
        answered.add(matches[0])
      }
    }
    for (const burst of bursts) {
      const talk = talks.get(channel)
      const onlyNoise = burst.every(
        (draft) =>
          !draft.files.length &&
          !draft.links.length &&
          !hqCutVoice(draft.text) &&
          (hqDmCloses(draft.text) || (!!talk && hqDmMayClose(draft.text)))
      )
      const shown = burst.some((draft) => raised.has(hqIntakeKey(draft)))
      if (answered.has(burst)) {
        dropped.push({ burst, reason: 'owner_after' })
        continue
      }
      // Why all of it: closing words beside an unheard voice message may hide a request, so they keep it.
      if (burst.every(hqUnheardVoice)) {
        dropped.push({ burst, reason: 'voice' })
        continue
      }
      if (onlyNoise && !shown && !hqDmStillOpen(burst, talk, asked)) {
        dropped.push({ burst, reason: 'noise' })
        continue
      }
      const owned = shown ? null : hqDmOwnerTalk(burst, talk, now)
      if (owned === 'answered') {
        dropped.push({ burst, reason: 'owner_talk' })
      } else if (owned && typeof owned === 'object') {
        waiting.push({ burst, until: owned.until })
      } else {
        const card = hqJoinDm(burst)
        // Why: a line read late, or beside a voice message nobody heard, may have more to answer.
        const unsure = burst.some(
          (line) => line.ownerSpoke || hqUnheardVoice(line) || hqCutVoice(line.text)
        )
        out.push(
          owned
            ? {
                ...card,
                ownerSpoke: true,
                ...(owned === 'replied' && !unsure
                  ? { ownerAnswered: [card.ts, ...(card.more ?? [])] }
                  : {})
              }
            : card
        )
      }
    }
  }
  return { drafts: out, dropped, waiting }
}
