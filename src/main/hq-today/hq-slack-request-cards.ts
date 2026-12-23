import { createHash } from 'node:crypto'
import {
  HQ_DM_BURST_GAP_MS,
  hqDmParts,
  hqFoldDmBursts,
  hqIsDirectDm,
  hqJoinDm
} from '../../shared/hq-dm-burst'
import { hqDmRefConflict } from '../../shared/hq-dm-burst-topic'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'
import { hqRouterNoteOnce } from './hq-router-quiet-note'
import { hqRouterLogKey } from './hq-intake-close-route'
import { hqIntakeKey, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { answersWaiting } from './hq-intake-answers'
import type { HqDmTalkState, HqDmTalkStore } from './hq-dm-owner-talk-store'
import type { HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

export function hqDirectVersion(draft: HqIntakeDraft): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        draft.threadTs,
        draft.authorSlackId,
        draft.author,
        draft.text,
        draft.permalink,
        draft.links,
        draft.files,
        draft.more,
        draft.dmParts?.map(({ dmSeenAt: _seen, ...part }) => part)
      ])
    )
    .digest('hex')
}

export function hqDirectCard(draft: HqIntakeDraft, prev?: HqIntake): HqIntake {
  const { ownerReplies: _owner, talk: _talk, route: _route, noChat: _placement, ...message } = draft
  const same = prev && hqDirectVersion(prev) === hqDirectVersion(draft)
  return {
    ...message,
    repoId: null,
    project: null,
    summary: 'Choose a chat or mark this message in Slack.',
    ...(same && prev.sourceScope ? { sourceScope: prev.sourceScope } : {}),
    ...(same && prev.route ? { route: prev.route } : {}),
    ...(same && prev.noChat ? { noChat: prev.noChat } : {}),
    ...(prev?.notMine ? { notMine: prev.notMine } : {}),
    ...(prev?.ownerSpoke ? { ownerSpoke: true as const } : {})
  }
}

export function hqDmBurstWithout(card: HqIntake, message: { ts: string; text: string }): HqIntake {
  if (card.dmParts) {
    return hqDirectCard(hqJoinDm(hqDmParts(card).filter((part) => part.ts !== message.ts)))
  }
  // Older cards retained only the combined text and message IDs.
  const { more: _more, lastAt: _lastAt, ...rest } = card
  const more = (card.more ?? []).filter((ts) => ts !== message.ts)
  const lines = card.text.split('\n')
  const own = message.text.split('\n')
  const at = lines.findIndex((_line, i) => i > 0 && own.every((line, j) => lines[i + j] === line))
  const text =
    at > 0 ? [...lines.slice(0, at), ...lines.slice(at + own.length)].join('\n') : card.text

  return hqDirectCard({ ...rest, text, ...(more.length ? { more, lastAt: card.lastAt } : {}) })
}

export type HqDmWaiting = Pick<PulseWaiting, 'sourceRef' | 'createdAt' | 'title' | 'detail'> & {
  author: string | null
  sentMessageId?: string | null
}

export function hqMayAnswerDm(card: HqIntakeDraft, waiting: HqDmWaiting): boolean {
  if (waiting.author && waiting.author !== card.authorSlackId) {
    return false
  }
  const thread = parseSlackThreadRef(waiting.sourceRef)
  if (thread ? thread.channel !== card.channel : !!waiting.sourceRef || !waiting.author) {
    return false
  }
  const after = Math.min(waiting.createdAt, thread ? Number(thread.threadTs) * 1000 : Infinity)
  if ((card.lastAt ?? card.at) < after) {
    return false
  }
  if (thread && thread.threadTs === card.threadTs) {
    return true
  }
  return !hqDmRefConflict(
    [waiting.title, waiting.detail].join('\n'),
    [card.text, ...card.links].join('\n')
  )
}

const TALK_KEPT_MS = 7 * 86400000

/** Rehydrate an open group before folding a partial Slack search. An edit can split it again. */
export function hqReadRequests(
  deps: HqSlackIntakeDeps,
  requests: readonly HqIntakeDraft[],
  marks: readonly HqIntakeDraft[],
  /** Absent on a pass that did not read the messages: it says nothing about those waiting. */
  talkStore?: HqDmTalkStore
) {
  const observedAt = deps.now()
  const marked = new Set(marks.map((draft) => hqIntakeKey(draft)))
  const say = (draft: HqIntakeDraft, outcome: string): void =>
    hqRouterNoteOnce(hqReadRequests, hqIntakeKey(draft), outcome, deps.noteMark)
  const seen = new Map(
    requests.map(({ voiceNote: _note, ...draft }) => [hqIntakeKey(draft), draft])
  )
  for (const draft of requests.filter(({ voiceNote }) => voiceNote)) {
    say(draft, `Slack transcription ${draft.voiceNote}`)
  }
  const handled = deps.handled?.() ?? new Set()
  const answers = deps.answers?.() ?? []
  const prior: HqIntake[] = []
  const closed = { heads: new Set<string>(), members: new Set<string>() }
  const shown = new Set<string>()
  const absorbed = new Set<string>()
  const carded = new Set<string>()
  const talk = talkStore?.read()
  const keyOf = (channel: string, ts: string) => hqIntakeKey({ channel, ts })
  for (const [key, raw] of deps.raised()) {
    const card = readHqIntake(raw)
    if (
      !card ||
      card.venue !== 'dm' ||
      card.pasted ||
      card.aiVia ||
      (!hqIsDirectDm(card) && (card.via || !card.route))
    ) {
      continue
    }
    prior.push(card)
    const ids = [card.ts, ...(card.more ?? [])].map((ts) => keyOf(card.channel, ts))
    for (const id of ids) {
      carded.add(id)
    }
    // Why: a receipt settles exactly the messages that were sent, and a message given back is the owner's
    // to place; a new line is its own card either way.
    if (
      card.waitingReview ||
      card.sent ||
      card.taken ||
      card.deliveryPending ||
      card.noChat?.stop === 'rejected' ||
      handled.has(key)
    ) {
      for (const id of ids) {
        closed.members.add(id)
      }
      continue
    }
    if (!card.directRequest) {
      continue
    }
    shown.add(key)
    const last = card.lastAt ?? card.at
    const nearby = requests.some(
      (draft) =>
        hqIsDirectDm(draft) &&
        draft.channel === card.channel &&
        draft.threadTs === card.threadTs &&
        !!draft.authorSlackId &&
        draft.authorSlackId === card.authorSlackId &&
        draft.at > last &&
        draft.at - last <= HQ_DM_BURST_GAP_MS
    )
    if (!nearby && !ids.some((id) => seen.has(id))) {
      continue
    }
    if (card.dmParts || !card.more?.length) {
      for (const part of hqDmParts(card)) {
        const id = hqIntakeKey(part)
        const current = seen.get(id)
        if (current && part.dmSeenAt !== undefined) {
          seen.set(id, { ...current, dmSeenAt: part.dmSeenAt })
        } else if (!current && !marked.has(id)) {
          seen.set(id, part)
        }
      }
    } else if (!ids.every((id) => seen.has(id))) {
      for (const id of ids.slice(1)) {
        closed.members.add(id)
      }
      seen.delete(key)
    }
  }
  for (const [key, { version }] of Object.entries(talk?.answered ?? {})) {
    const draft = seen.get(key)
    if (draft && hqDirectVersion(draft) === version) {
      closed.members.add(key)
    } else if (draft) {
      seen.set(key, { ...draft, ownerSpoke: true })
    }
  }
  // Why: Slack keeps the first timestamp on an edit, so an older answer of his would close the new words.
  for (const { card } of talk?.held ?? []) {
    const key = hqIntakeKey(card)
    const draft = seen.get(key)
    if (draft && (card.ownerSpoke || hqDirectVersion(draft) !== hqDirectVersion(card))) {
      seen.set(key, { ...draft, ownerSpoke: true })
    }
  }
  const resting = (talk?.held ?? []).filter(({ until, card }) => {
    const key = hqIntakeKey(card)
    if (seen.has(key) || carded.has(key) || marked.has(key)) {
      return false
    }
    if (observedAt < until) {
      return true
    }
    // Why his card only: the search no longer reaches it (Orca+ was closed), and he may have answered.
    seen.set(key, { ...card, ownerSpoke: true })
    return false
  })
  for (const [key, draft] of seen) {
    if (!hqIsDirectDm(draft) || marked.has(key) || closed.members.has(key)) {
      continue
    }
    if (draft.dmSeenAt === undefined) {
      seen.set(key, { ...draft, dmSeenAt: observedAt })
    }
    if (
      handled.has(key) ||
      answersWaiting(draft, answers, { loose: false }) ||
      deps.aiHas?.(draft) ||
      deps.sendFirst?.sends(hqRouterLogKey(draft)).some((send) => send.refusedAt === null)
    ) {
      closed.members.add(key)
    }
    absorbed.add(key)
  }
  const askedWith = (): ReadonlySet<string> => {
    const questions = (deps.dmWaitings?.() ?? []).flatMap((waiting) => {
      const ref = parseSlackMessageRef(waiting.sourceRef)
      return ref ? `${ref.channel}|${waiting.sentMessageId ?? ref.ts}` : []
    })
    return new Set(questions)
  }
  const folded = hqFoldDmBursts([...seen.values()], marked, closed, askedWith, shown, observedAt)
  for (const { burst, reason } of folded.dropped) {
    if (reason === 'voice') {
      say(burst[0], 'no card: a voice message without a transcript')
    } else if (reason === 'noise') {
      say(burst[0], 'no card: closing words, no open question before them')
    } else if (reason === 'owner_talk') {
      say(burst[0], 'no card: the owner answered it himself')
    }
  }
  for (const { burst, until } of folded.waiting) {
    say(burst[0], 'waits: the owner is talking there himself')
    deps.wakeDmAt?.(until)
  }
  if (talk) {
    const out = new Set(
      folded.drafts.flatMap((draft) =>
        [draft.ts, ...(draft.more ?? [])].map((ts) => keyOf(draft.channel, ts))
      )
    )
    const fresh = (at: number): boolean => at > observedAt - TALK_KEPT_MS
    const next: HqDmTalkState = {
      held: [
        ...resting,
        // Why until its card is up: a poll that fails after this line would lose the message.
        ...talk.held.filter(({ card }) => {
          const key = hqIntakeKey(card)
          return out.has(key) && !carded.has(key) && !marked.has(key)
        }),
        ...folded.waiting.flatMap(({ burst, until }) =>
          burst.map((draft) => ({ until, card: hqDirectCard(draft) }))
        )
      ].filter(({ card }) => fresh(card.at)),
      answered: Object.fromEntries([
        ...Object.entries(talk.answered).filter(([, { at }]) => fresh(at)),
        ...folded.dropped
          .filter(({ reason }) => reason === 'owner_talk')
          .flatMap(({ burst }) =>
            burst.map(
              (draft) =>
                [hqIntakeKey(draft), { at: draft.at, version: hqDirectVersion(draft) }] as const
            )
          )
      ])
    }
    if (JSON.stringify(next) !== JSON.stringify(talk)) {
      talkStore?.write(next)
    }
  }
  for (const draft of folded.drafts) {
    absorbed.delete(hqIntakeKey(draft))
  }
  return { mentioned: folded.drafts, absorbed, prior }
}

// Only insert new cards. A partial snapshot cannot safely replace the rest of the inbox.
export function saveUnmarkedRequests(
  deps: HqSlackIntakeDeps,
  requests: readonly HqIntakeDraft[],
  since: number
): void {
  if (!deps.addDirect || !deps.localRequests?.()) {
    return
  }
  const seen = new Set(deps.raised().keys())
  const answers = deps.answers?.() ?? []
  const handled = deps.handled?.()
  for (const draft of requests) {
    const key = hqIntakeKey(draft)
    if (
      draft.via !== 'mention' ||
      !draft.directRequest ||
      draft.at < since ||
      seen.has(key) ||
      handled?.has(key) ||
      deps.aiHas?.(draft) ||
      answersWaiting(draft, answers, { loose: false })
    ) {
      continue
    }
    seen.add(key)
    deps.addDirect(hqDirectCard(draft))
  }
}
