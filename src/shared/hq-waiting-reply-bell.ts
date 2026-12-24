// Custom build (hq-reply-approve): a person answered what a chat waits for. The answer waits in the
// bell (and pops bottom-right) until the owner passes it to that chat, opens the chat, or skips it —
// it never reaches the chat on its own.
import type { PulseBellInput } from './pulse-bell'
import type { PulseWaiting } from './pulse-types'
import { clickUpWaitingUrl, hqWaitingEvidence, slackThreadUrl } from './hq-waiting-replies'
import { readHqWaitingTags } from './hq-waiting-tags'

export const HQ_WAITING_REPLY_KIND = 'hq-waiting-reply'

export const HQ_WAITING_REPLY_ACTION = {
  deliver: 'reply-deliver',
  open: 'reply-open',
  skip: 'reply-skip',
  /** Custom build (hq-plus-cards): HQ+'s own button — the answer settles the waiting, on the owner's click. */
  close: 'reply-close'
} as const

export type HqWaitingReplyRef = {
  waitingId: string
  /** The native chat that asked; null for a waiting recorded by hand. */
  sessionId: string | null
  worktreeId: string | null
  project: string | null
  /** What the chat waits for, and when it asked. */
  question: string
  askedAt: number
  /** Custom build (hq-plus-cards): the owner's own words that asked, when the reader found them. */
  asked?: string | null
  /** Custom build (pulse-next, C1): the chat's own plan for this answer (`--next`), so Pass-to-chat keeps it. */
  nextAction?: string | null
  author: string
  replyTs: string
  reply: string
  questionLink?: string | null
  replyLink?: string | null
  /** Custom build (hq-reply-source-link): where it was said — the answer, else the question. */
  link: string | null
  /** The router leaves it to the owner (Manual): its card is on HQ+'s Router page, not in the feed. */
  byHand?: true
  /** With `byHand`: every message the answer is made of. */
  replyParts?: string[]
}

export type HqWaitingReplyPassResult =
  | { ok: true; deliveredTo?: string }
  /** `noTarget`: no chat could be named, so nothing was sent; without it `no-chat` may hide a send that
   *  is not confirmed yet. `edited`: held, the person has changed the answer since. */
  | {
      ok: false
      reason: 'gone' | 'no-chat'
      alreadyRoutedElsewhere?: true
      noTarget?: true
      edited?: true
    }
  /** Custom build (hq-request-ledger, 19.7): the chain's live end is closed — the owner picks
   *  between reopening it and a new chat that gets `prompt`. */
  | {
      ok: false
      reason: 'chat-closed'
      liveSessionId?: string
      liveWorktreeId?: string
      prompt?: string
    }

/** Custom build (hq-plus-person-replies): the routing rule's word on an answer — held while it is
 *  still being judged, else why it was left for the owner. */
export type HqWaitingReplyNote = (waiting: PulseWaiting) => {
  hold: boolean
  why: string | null
  byHand?: boolean
}

export function hqWaitingReplyBellItems(
  open: readonly PulseWaiting[],
  personName: (personId: string) => string | null,
  note?: HqWaitingReplyNote
): PulseBellInput[] {
  return open.flatMap((waiting) => {
    const routed: ReturnType<HqWaitingReplyNote> = note?.(waiting) ?? { hold: false, why: null }
    if (
      routed.hold ||
      waiting.direction !== 'on-them' ||
      waiting.repliedAt === null ||
      waiting.replyDeliveredAt !== null ||
      !waiting.replyTs ||
      !waiting.reply
    ) {
      return []
    }
    const author =
      waiting.replyAuthor ?? (waiting.personId ? personName(waiting.personId) : null) ?? 'Someone'
    const ref: HqWaitingReplyRef = {
      waitingId: waiting.id,
      sessionId: waiting.agentSessionId,
      worktreeId: waiting.worktreeId,
      project: waiting.project,
      question: waiting.title,
      askedAt: waiting.createdAt,
      asked: readHqWaitingTags(waiting.detail).text?.slice(0, 600) ?? null,
      nextAction: waiting.nextAction?.slice(0, 500) ?? null,
      author,
      replyTs: waiting.replyTs,
      reply: waiting.reply,
      questionLink: hqWaitingEvidence(waiting.questionLink ?? (waiting.sourceRef || waiting.source))
        ?.link,
      replyLink: hqWaitingEvidence(waiting.replyLink)?.link,
      link:
        clickUpWaitingUrl(waiting.replyLink, null) ??
        waiting.replyLink ??
        slackThreadUrl(waiting.sourceRef) ??
        clickUpWaitingUrl(waiting.questionLink ?? (waiting.sourceRef || waiting.source), null),
      ...(routed.byHand
        ? {
            byHand: true as const,
            ...(waiting.replyParts?.length ? { replyParts: [...waiting.replyParts] } : {})
          }
        : {})
    }
    const chat = waiting.agentSessionId !== null
    return [
      {
        kind: HQ_WAITING_REPLY_KIND,
        title: `${author} replied`,
        body: [
          [waiting.project, `«${waiting.title}»`].filter(Boolean).join(' · '),
          ref.reply.replace(/\s+/g, ' ').slice(0, 400),
          ...(routed.why ? [routed.why] : [])
        ].join('\n'),
        urgency: 'urgent',
        refKind: 'waiting',
        refId: JSON.stringify(ref),
        actions: chat
          ? [
              { id: HQ_WAITING_REPLY_ACTION.deliver, label: 'Pass to chat' },
              { id: HQ_WAITING_REPLY_ACTION.open, label: 'Open chat' },
              { id: HQ_WAITING_REPLY_ACTION.skip, label: 'Skip' }
            ]
          : [{ id: HQ_WAITING_REPLY_ACTION.skip, label: 'Got it' }],
        dedupeKey: `${HQ_WAITING_REPLY_KIND}:${waiting.id}:${waiting.replyTs}`,
        // Why: a person answers in a burst; each new message grows the same card, not a new one.
        replaces: `${HQ_WAITING_REPLY_KIND}:${waiting.id}:`
      }
    ]
  })
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

export function readHqWaitingReplyRef(refId: string | null): HqWaitingReplyRef | null {
  let raw: unknown
  try {
    raw = refId ? JSON.parse(refId) : null
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const field = (key: string): string | null => text(Reflect.get(raw, key))
  const waitingId = field('waitingId')
  const replyTs = field('replyTs')
  if (!waitingId || !replyTs) {
    return null
  }
  const parts: unknown = Reflect.get(raw, 'replyParts')
  return {
    waitingId,
    sessionId: field('sessionId'),
    worktreeId: field('worktreeId'),
    project: field('project'),
    question: field('question') ?? '',
    asked: field('asked'),
    nextAction: field('nextAction'),
    askedAt:
      typeof Reflect.get(raw, 'askedAt') === 'number' ? Number(Reflect.get(raw, 'askedAt')) : 0,
    author: field('author') ?? 'Someone',
    replyTs,
    reply: field('reply') ?? '',
    questionLink: field('questionLink'),
    replyLink: field('replyLink'),
    link: field('link'),
    ...(Reflect.get(raw, 'byHand') === true ? { byHand: true as const } : {}),
    ...(Array.isArray(parts)
      ? { replyParts: parts.filter((ts): ts is string => typeof ts === 'string') }
      : {})
  }
}

/** The same answer to the same question: the router mode may change who passes it under an open picker. */
export function sameHqWaitingReply(a: HqWaitingReplyRef | null, b: HqWaitingReplyRef): boolean {
  const content = (ref: HqWaitingReplyRef | null): string =>
    JSON.stringify(ref && { ...ref, byHand: undefined, replyParts: undefined })
  return content(a) === content(b)
}
