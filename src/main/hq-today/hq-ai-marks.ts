// Custom build (owner 09.12, «🤖 и ✅ на любом сообщении, которое ИИ взяло»): the 🤖 means a chat took the
// Slack message, the ✅ that the chat finished it — on every way a message reaches a chat, not only the
// router's own send: the owner's Send / New chat from a card, a person's answer passed to the chat that
// waits, a chat's reply in the message's thread. A 👾 on a message a chat already has is not sent again;
// the owner gets a bell line naming that chat instead. The record is pulse's slack_ai_marks.
import {
  isHqReactionReply,
  parseSlackMessageRef,
  parseSlackThreadRef
} from '../../shared/hq-waiting-replies'
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_TITLE_MAX
} from '../../shared/hq-journal'
import type { HqJournalInput } from '../../shared/hq-journal'
import type { PulseWaiting } from '../../shared/pulse-types'
import type { SlackOwnerResult } from '../slack/slack-owner-actions'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

export type HqAiMarkVia = 'router' | 'owner' | 'answer' | 'reply'
export type HqSlackMessage = { channel: string; ts: string }

export type HqAiMarkRow = HqSlackMessage & {
  chat: string
  liveChat: string
  via: HqAiMarkVia
  at: number
  doneAt: number | null
}

/** The pulse side (pulse-ai-marks.ts), through pulseRouter(). */
export type HqAiMarksStore = {
  aiTaken: (input: HqSlackMessage & { chat: string; via: HqAiMarkVia; at: number }) => boolean
  aiReleased: (
    input: HqSlackMessage & { chat?: string | null; keep?: string | null; at: number }
  ) => void
  aiMarkOf: (channel: string, ts: string) => HqAiMarkRow | null
  aiMarksToFinish: (since: number) => HqAiMarkRow[]
  aiFinished: (input: HqSlackMessage & { chat: string; at: number }) => void
  /** The chat the router itself sent the message to (router_sends and older records). */
  sentMessage: (channel: string | null, ts: string) => string | null
  liveChat: (sessionId: string) => string
}

export type HqAiMarksDeps = {
  store: () => HqAiMarksStore
  /** The 🤖's emoji name; null while the router is off or the mark is turned off. */
  takenName: () => string | null
  react: (channel: string, ts: string, name: string, on: boolean) => Promise<SlackOwnerResult>
  ack: (channel: string, ts: string) => Promise<SlackOwnerResult>
  now: () => number
  warn?: (message: string) => void
  /** Owner 10.12: the Router card for messages a chat took by itself (answer, reply) that are news. */
  card?: (input: {
    messages: HqSlackMessage[]
    chat: string
    via: 'answer' | 'reply'
    draft?: HqIntakeDraft
    threadTs?: string | null
  }) => void
  /** Router T1b: the chat finished and the ✅ stands — the card still up for the message closes. */
  closeCards?: (mark: HqAiMarkRow, thanked: (channel: string, ts: string) => boolean) => void
  /** Owner 10.12: of the messages a chat took by itself (answer, reply), the one that gives it work —
   *  only that one gets the 🤖, the record and the card; null — none does, or the check failed. */
  worth?: (input: {
    messages: HqSlackMessage[]
    question: string | null
    firstText: string | null
    /** The Slack thread the messages are in (a passed answer's); null at the top level. */
    threadTs: string | null
  }) => Promise<HqSlackMessage | null>
}

export type HqAiMarks = {
  /** A chat took these messages: recorded, and the 🤖 put on each one that is news; returns those.
   *  `draft`: the first message's words when the caller has them (a passed answer's), for its card.
   *  `question`: what the chat asked (a passed answer's waiting), for the work check. With `worth` set,
   *  an answer or reply is checked first and taken later — this returns [] for it. */
  take: (
    messages: readonly HqSlackMessage[],
    chat: string,
    via: HqAiMarkVia,
    draft?: HqIntakeDraft,
    question?: string | null
  ) => HqSlackMessage[]
  /** No chat has them now (Cancel, «не моё»): the record ends; the 🤖 is the caller's. */
  release: (messages: readonly HqSlackMessage[]) => void
  /** Which chat has this message, and whether it finished it; null when no chat has it. */
  already: (channel: string, ts: string) => HqAiAlready | null
  /** The ✅ on every message whose chat closed done; returns how many got one. */
  finish: (since: number) => Promise<number>
}

export type HqAiAlready = { chat: string; done: boolean }

// Why these finish a row: the ✅ is there, or this token can never put it (no scope, message deleted)
// — retrying is noise.
const FINAL: ReadonlySet<SlackOwnerResult> = new Set(['done', 'already', 'missing-scope', 'gone'])

export function createHqAiMarks(deps: HqAiMarksDeps): HqAiMarks {
  const warn = (message: string): void => (deps.warn ?? console.warn)(message)
  /** The 🤖 on each message a chat just took and, for one it took by itself, the Router card. */
  const markNews = (
    news: readonly HqSlackMessage[],
    chat: string,
    via: HqAiMarkVia,
    draft?: HqIntakeDraft,
    threadTs: string | null = null
  ): void => {
    const name = news.length > 0 ? deps.takenName() : null
    for (const message of news) {
      if (name) {
        void deps
          .react(message.channel, message.ts, name, true)
          .catch((error: unknown) => warn(`[hq-ai-marks] 🤖 not set: ${errorText(error)}`))
      }
    }
    // Why (owner 10.12): the 🤖 was in Slack and the router was empty — a message a chat took by
    // itself gets its card too; the router's own sends and the owner's already have one.
    if (news.length > 0 && (via === 'answer' || via === 'reply')) {
      try {
        deps.card?.({ messages: [...news], chat, via, ...(draft ? { draft } : {}), threadTs })
      } catch (error) {
        warn(`[hq-ai-marks] card not raised: ${errorText(error)}`)
      }
    }
  }
  const takeNow = (
    messages: readonly HqSlackMessage[],
    chat: string,
    via: HqAiMarkVia,
    draft?: HqIntakeDraft
  ): HqSlackMessage[] => {
    const at = deps.now()
    const news: HqSlackMessage[] = []
    for (const message of uniqueMessages(messages)) {
      let fresh = false
      try {
        // Why (Codex 09.12): the owner's choice (Send, Wrong chat) is the one chat that has it now —
        // the chat it was taken from gets no ✅ for it.
        if (via === 'owner') {
          deps.store().aiReleased({ ...message, keep: chat, at })
        }
        fresh = deps.store().aiTaken({ ...message, chat, via, at })
      } catch (error) {
        warn(`[hq-ai-marks] not recorded: ${errorText(error)}`)
      }
      if (fresh) {
        news.push(message)
      }
    }
    markNews(news, chat, via, draft)
    return news
  }
  // Why (Codex 10.12): the record is written at once — a 👾 while the check runs must see the chat has
  // it, and the take time is the delivery's; the check then puts the 🤖 and the card on the one message
  // with work and closes the record of the rest without a ✅ — kept, not released (Codex r4): a 👾 later
  // must still see the chat has them, or the router would send them again.
  const takeChecked = (
    worth: NonNullable<HqAiMarksDeps['worth']>,
    messages: readonly HqSlackMessage[],
    chat: string,
    via: 'answer' | 'reply',
    draft: HqIntakeDraft | undefined,
    question: string | null
  ): HqSlackMessage[] => {
    const at = deps.now()
    const news = uniqueMessages(messages).filter((message) => {
      try {
        return deps.store().aiTaken({ ...message, chat, via, at })
      } catch (error) {
        warn(`[hq-ai-marks] not recorded: ${errorText(error)}`)
        return false
      }
    })
    if (news.length === 0) {
      return []
    }
    const threadTs = draft?.threadTs ?? null
    void worth({ messages: news, question, firstText: draft?.text ?? null, threadTs })
      .catch(() => null)
      .then((pick) => {
        for (const message of news) {
          if (pick && message.channel === pick.channel && message.ts === pick.ts) {
            continue
          }
          try {
            deps.store().aiFinished({ ...message, chat, at: deps.now() })
          } catch (error) {
            warn(`[hq-ai-marks] close not recorded: ${errorText(error)}`)
          }
        }
        if (pick) {
          markNews([pick], chat, via, draft && draft.ts === pick.ts ? draft : undefined, threadTs)
        }
      })
      .catch((error: unknown) => warn(`[hq-ai-marks] not checked: ${errorText(error)}`))
    return news
  }
  // Why in memory: a row is also «done» when its message gave no work, so doneAt alone proves no ✅. After a
  // restart a card of several messages stays for the owner.
  const thankedKeys = new Set<string>()
  const keyOf = (channel: string, ts: string): string => `${channel}:${ts}`
  return {
    take: (messages, chat, via, draft, question) => {
      if (!chat || chat === 'new') {
        return []
      }
      // Why (owner 10.12): «Привет» / «сегодня сделаем» got a 🤖 and a card — a message a chat took by
      // itself is marked only when it gives the chat work; the router's and the owner's stay as they are.
      if (deps.worth && (via === 'answer' || via === 'reply')) {
        return takeChecked(deps.worth, messages, chat, via, draft, question ?? null)
      }
      return takeNow(messages, chat, via, draft)
    },
    release: (messages) => {
      const at = deps.now()
      for (const message of uniqueMessages(messages)) {
        try {
          deps.store().aiReleased({ ...message, at })
        } catch (error) {
          warn(`[hq-ai-marks] release not recorded: ${errorText(error)}`)
        }
      }
    },
    already: (channel, ts) => hqAiAlreadyWith(deps.store(), channel, ts),
    finish: async (since) => {
      let thanked = 0
      for (const mark of deps.store().aiMarksToFinish(since)) {
        const result = await deps.ack(mark.channel, mark.ts).catch(() => 'failed' as const)
        if (FINAL.has(result)) {
          deps.store().aiFinished({ ...mark, at: deps.now() })
          thanked += result === 'done' ? 1 : 0
          if (result === 'done' || result === 'already') {
            thankedKeys.add(keyOf(mark.channel, mark.ts))
            try {
              deps.closeCards?.(mark, (channel, ts) => thankedKeys.has(keyOf(channel, ts)))
            } catch (error) {
              warn(`[hq-ai-marks] card not closed: ${errorText(error)}`)
            }
          }
        }
      }
      return thanked
    }
  }
}

/** A 👾's check: the chat that has the message by the ai record, else by the router's own sends. */
export function hqAiAlreadyWith(
  store: Pick<HqAiMarksStore, 'aiMarkOf' | 'sentMessage' | 'liveChat'>,
  channel: string,
  ts: string
): HqAiAlready | null {
  const mark = store.aiMarkOf(channel, ts)
  if (mark) {
    return { chat: mark.liveChat, done: mark.doneAt !== null }
  }
  const sent = store.sentMessage(channel, ts)
  return sent ? { chat: store.liveChat(sent), done: false } : null
}

/** The bell line of a 👾 on a message a chat already has: «уже в <чат>, сделано|в работе», with the chat
 *  to open. Once per message and state — a poll that sees the same 👾 again writes nothing. */
export function hqAiAlreadyLine(
  place: HqSlackMessage,
  already: {
    chat: string
    title: string | null
    done: boolean
    project?: string | null
  }
): HqJournalInput {
  const state = already.done ? 'сделано' : 'в работе'
  const title = `уже в ${already.title || 'чате'}, ${state}`
  return {
    workspace: HQ_JOURNAL_ALL_ROOMS,
    kind: HQ_JOURNAL_KIND.routerOutcome,
    address: null,
    personId: null,
    needs: 'nobody',
    status: 'done',
    replyTo: null,
    refKind: 'router',
    source: 'hq-router',
    title:
      title.length > HQ_JOURNAL_TITLE_MAX ? `${title.slice(0, HQ_JOURNAL_TITLE_MAX - 1)}…` : title,
    sessionId: already.chat,
    project: already.project ?? null,
    refId: `slack:${place.channel}:${place.ts}`,
    dedupeKey: `router-already:${place.channel}:${place.ts}:${state}`
  }
}

/** The Slack messages a passed answer stands for: its own and its parts, in the channel its link (else
 *  the question's place) names. None for a reaction answer, a skipped one, or one with no place. */
export function hqWaitingAnswerMessages(waiting: PulseWaiting): HqSlackMessage[] {
  if (!waiting.replyTs || waiting.replySkipped || isHqReactionReply(waiting)) {
    return []
  }
  const channel =
    parseSlackMessageRef(waiting.replyLink)?.channel ??
    parseSlackThreadRef(waiting.sourceRef)?.channel ??
    null
  if (!channel) {
    return []
  }
  return [waiting.replyTs, ...(waiting.replyParts ?? [])].map((ts) => ({
    channel,
    ts
  }))
}

/** The chat a delivered answer reached: the one it was sent to, else the chat that asked. */
export function hqWaitingAnswerChat(waiting: PulseWaiting): string | null {
  return waiting.replyDeliveredTo || waiting.agentSessionId || null
}

/** A chat's own message in a thread answers the thread's root — the root is what it took. Not when the
 *  message is the root itself (a new thread), nor at the top level of a DM (no message is named). */
export function hqThreadRootOfReply(key: string, ts: string): HqSlackMessage | null {
  const place = /^slack:([A-Z0-9]+):(\d+\.\d+)$/.exec(key)
  if (!place?.[1] || !place[2] || place[2] === ts) {
    return null
  }
  return { channel: place[1], ts: place[2] }
}

function uniqueMessages(messages: readonly HqSlackMessage[]): HqSlackMessage[] {
  const seen = new Set<string>()
  return messages.filter((message) => {
    const id = `${message.channel}:${message.ts}`
    if (!message.channel || !message.ts || seen.has(id)) {
      return false
    }
    seen.add(id)
    return true
  })
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// The app's one instance, set when the HQ router starts; null before that and in tests.
let installed: HqAiMarks | null = null

export function installHqAiMarks(marks: HqAiMarks | null): void {
  installed = marks
}

export function hqAiMarks(): HqAiMarks | null {
  return installed
}

/** A chat's reply in a thread took its root (outgoing-sent-recorder's default). */
export function hqAiTakeReply(root: HqSlackMessage, chat: string): void {
  installed?.take([root], chat, 'reply')
}
