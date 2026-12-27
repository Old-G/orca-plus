// Custom build (hq-router, plan router T1, owner 26.11): one route per 👾 (or pasted link) — the exact
// signals first (crumb, bound thread, task / MR / branch), else Jev's choice over eight open chats, the
// small Claude model when Jev has not answered in 3 s. Only a bound thread is sent by itself.
import {
  HQ_ROUTER_JEV_MODEL,
  HQ_ROUTER_JEV_URL,
  hqRouteBySignals,
  hqRouterTopicVeto,
  hqRouteNewMark,
  hqRouterEligible,
  hqRouterOpenTopics,
  hqRouterShortlist,
  type HqRoute,
  type HqRouterChat,
  type HqRouterInput,
  type HqRouterTopic
} from '../../shared/hq-router'
import {
  hqRouteByModel,
  hqRouterFallbackAnswer,
  hqRouterFallbackPrompt,
  hqRouterJevAnswer,
  hqRouterJevBody
} from '../../shared/hq-router-model'
import {
  hqRouteByTopics,
  hqRouterTopicBody,
  hqRouterTopicPrompt
} from '../../shared/hq-router-topics'
import { parseHqCrumbs, type HqCrumbFooter, type HqRouterCrumb } from '../../shared/hq-router-crumb'
import { HQ_INTAKE_TEXT_MAX, HQ_ROUTER_TEXT_CHANNEL } from '../../shared/hq-slack-intake'
import { hqRouterLinkedMessage } from '../../shared/hq-router-refs'
import { hqTriageGuess } from './hq-router-triage'
import { hqLoopQuestion } from '../../shared/hq-open-loop-text'
import { hqRouterPasteAuthor } from '../../shared/hq-router-paste'
import type { HqRouterCrumbLookup } from '../orca-plus/pulse/pulse-router'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import type { observeRouter } from './hq-router-observe'
import { hqRouterDmLines } from './hq-router-wait'
import {
  askChatAndProjects,
  hqRouterMessage,
  withRouteProjects,
  type HqRouterProjectDeps,
  type HqRouterRead
} from './hq-router-route-projects'

export { hqRouterLinkedMessage }
export const HQ_ROUTER_FALLBACK_MODEL = 'haiku'

export type HqRouterDeps = {
  observe?: ReturnType<typeof observeRouter>
  chats: () => HqRouterChat[] | Promise<HqRouterChat[]>
  work?: (bound: readonly string[], thread: readonly string[]) => HqRoute | null
  /** The task our message (or the owner's earlier choice) bound this thread to (variant b, 26.11). */
  binding?: (
    lookup: Omit<HqRouterCrumbLookup, 'footers'>
  ) => { task?: string; chat: string; source: 'approve' | 'choice' } | null
  /** Router v2 T1: a work's chat now, its Lead once that closed, or neither (the card asks). */
  workTarget?: (work: string) => HqRouterCrumb
  crumb: (lookup: HqRouterCrumbLookup) => HqRouterCrumb | null
  boundChat: (conversationKey: string) => string | null
  leadOf?: (sessionId: string) => string | null
  history: (slackUserId: string) => string[]
  /** The thread's messages, oldest first, when the message is in one; read when routing. */
  thread?: (channel: string, threadTs: string) => Promise<string[] | null>
  /** Router v2 T2: the author's open topics, newest first (the registry «person × topic»). */
  topics?: (lookup: {
    slackUserId: string
    channel: string
    now: number
    conversationKey: string
  }) => HqRouterTopic[]
  /** DM burst (owner 18.12): the author's DM with the owner over the last 24 h, oldest first, as
   *  «Name: text» lines — the model's context. Read only when the model is asked, and only for a DM. */
  dmContext?: (channel: string, now: number) => Promise<string[] | null>
  /** Our open questions to this author, by the chat that asked. */
  waitsOn: (slackUserId: string) => Map<string, string[]>
  /** The chats whose open question to the author was asked where the message came. */
  waitsHere?: () => ReadonlySet<string>
  /** POSTs the Decisions API body; null when no key is set. */
  jev: ((body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>) | null
  fallback: (prompt: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  /** The room's projects for the offer on the card; absent: none is offered. */
  projects?: HqRouterProjectDeps
  /** Off: no crumb step (the owner's call on T1's measurement). */
  crumbs?: boolean
  timeoutMs?: number
  now: () => number
}

/** The route for one message. Never throws: with nothing to go on, the card asks the owner. */
export async function routeHqIntake(draft: HqIntakeDraft, deps: HqRouterDeps): Promise<HqRoute> {
  const read: HqRouterRead = {}
  const found = await routeHqIntakeRead(draft, deps, read)
  const routed = await withRouteProjects(draft, found, read, deps, () =>
    hqRouterDmLines(draft, deps.dmContext, deps.now(), deps.timeoutMs)
  )
  const route = read.veto ? { ...routed, topicVeto: true } : routed
  if (!draft.newMark && hqLoopQuestion(draft.text) === 'own' && !hqTriageGuess(route)) {
    return { ...route, askFirst: true, manual: true, auto: false, autoClass: null }
  }
  // Why (DM burst, owner 18.12): the route keeps the DM lines it was made from, so the chat it ends in
  // (a pick, or a new HQ chat when it is not sure) gets them with the burst.
  return read.lines?.length ? { ...route, dmContext: read.lines } : route
}

async function routeHqIntakeRead(
  draft: HqIntakeDraft,
  deps: HqRouterDeps,
  read: HqRouterRead
): Promise<HqRoute> {
  // Why first (owner 28.11): 🆕 is the owner's word that this is new work — no thread, crumb or chat is
  // read, so nothing can pull it into an old chat; the project comes from the card's guess.
  if (draft.newMark) {
    return hqRouteNewMark()
  }
  const now = deps.now()
  const thread =
    draft.threadTs && deps.thread
      ? await deps.thread(draft.channel, draft.threadTs).catch(() => null)
      : null
  const footers: HqCrumbFooter[] = [
    ...parseHqCrumbs(draft.text),
    // Why the thread from its newest end: the person answers the latest of ours.
    ...(thread ?? []).toReversed().flatMap((text) => parseHqCrumbs(text))
  ]
  const linked = hqRouterLinkedMessage(draft.links)
  const binding =
    deps.binding?.({
      channel: draft.channel,
      threadTs: draft.threadTs ?? null,
      linked,
      at: draft.at
    }) ?? null
  const conversationKey = `slack:${draft.channel}:${draft.threadTs ?? draft.ts}`
  const crumb =
    deps.crumbs === false
      ? null
      : binding?.source === 'approve'
        ? binding.task && deps.workTarget
          ? { ...deps.workTarget(binding.task), work: binding.task }
          : { chat: binding.chat, lead: deps.leadOf?.(binding.chat) ?? null, chatTitle: null }
        : deps.crumb({
            footers,
            channel: draft.channel,
            threadTs: draft.threadTs && draft.threadTs !== draft.ts ? draft.threadTs : null,
            linked,
            at: draft.at
          })
  const boundChat =
    (binding?.source === 'choice' ? binding.chat : null) ?? deps.boundChat(conversationKey)
  const message = hqRouterMessage(draft, thread)
  read.message = message
  const work = deps.work?.(
    [boundChat, crumb?.chat ?? crumb?.lead, binding?.chat].filter((id): id is string => !!id),
    thread ?? []
  )
  if (work) {
    return work
  }
  const waits = draft.authorSlackId ? deps.waitsOn(draft.authorSlackId) : new Map()
  const here = waits.size > 0 ? deps.waitsHere?.() : undefined
  const chats = hqRouterEligible(
    [draft.text, ...(thread ?? [])].join('\n'),
    (await deps.chats()).map((chat) => ({
      ...chat,
      waitsOnAuthor: waits.get(chat.sessionId) ?? chat.waitsOnAuthor,
      ...(here?.has(chat.sessionId) ? { waitsHere: true } : {})
    }))
  )
  deps.observe?.candidates(chats)
  const { channel, authorSlackId: slackUserId } = draft
  const input: HqRouterInput = {
    ...message,
    crumb,
    boundChat,
    boundByChoice: binding?.source === 'choice',
    history: draft.authorSlackId ? deps.history(draft.authorSlackId) : [],
    chats,
    // Why only a DM (owner 28.11): there an answer with no breadcrumb is to one of our talks with them.
    topics:
      slackUserId && deps.topics && (draft.venue === 'dm' || draft.venue === 'group')
        ? deps.topics({ slackUserId, channel, now, conversationKey })
        : undefined,
    now
  }
  // Why before the signals (Codex 18.12 R2): a topic route found by signals is dispatchable too.
  read.veto = hqRouterTopicVeto(input)
  const bySignals = hqRouteBySignals(input)
  if (bySignals) {
    return bySignals
  }
  // Why only now (DM burst, owner 18.12): the Slack read is for the model; an exact signal needs none.
  input.dmContext = await hqRouterDmLines(draft, deps.dmContext, now, deps.timeoutMs)
  read.lines = input.dmContext && [...input.dmContext]
  const short = hqRouterShortlist(input)
  const topics = hqRouterOpenTopics(input)
  if (topics.length > 1) {
    const byTopic = await routeByTopics(input, topics, short, deps, read)
    if (byTopic) {
      return byTopic
    }
  }
  deps.observe?.shortlist(short)
  if (short.length === 0) {
    return hqRouteByModel(input, short, null, HQ_ROUTER_JEV_MODEL)
  }
  const jev = deps.jev
  if (jev) {
    const response = await askChatAndProjects(jev, read, deps, (projects) =>
      hqRouterJevBody({ ...input, projects }, short)
    )
    const answer = response ? hqRouterJevAnswer(response, short) : null
    if (answer) {
      return hqRouteByModel(input, short, answer, 'Jev')
    }
  }
  const generated = await deps
    .fallback(hqRouterFallbackPrompt(input, short))
    .catch((error: unknown) => ({ ok: false as const, error: String(error) }))
  const answer = generated.ok ? hqRouterFallbackAnswer(generated.text, short) : null
  return hqRouteByModel(input, short, answer, 'Haiku')
}

/**
 * Router v2 T2: the model's pick among the author's topics only — Jev, else the fallback model; null when
 * neither picked one (or picked «new»), and the router goes on over all open chats.
 */
async function routeByTopics(
  input: HqRouterInput,
  topics: ReturnType<typeof hqRouterOpenTopics>,
  short: readonly HqRouterChat[],
  deps: HqRouterDeps,
  read: HqRouterRead
): Promise<HqRoute | null> {
  const chats = topics.map((hit) => hit.chat)
  deps.observe?.shortlist(chats)
  const jev = deps.jev
  if (jev) {
    const response = await askChatAndProjects(jev, read, deps, (projects) =>
      hqRouterTopicBody({ ...input, projects }, topics)
    )
    const answer = response ? hqRouterJevAnswer(response, chats) : null
    if (answer) {
      return hqRouteByTopics(input, topics, answer, 'Jev', short)
    }
  }
  const generated = await deps
    .fallback(hqRouterTopicPrompt(input, topics))
    .catch((error: unknown) => ({ ok: false as const, error: String(error) }))
  const answer = generated.ok ? hqRouterFallbackAnswer(generated.text, chats) : null
  return hqRouteByTopics(input, topics, answer, 'Haiku', short)
}

/** The Decisions API call with a key; a non-2xx answer is an error. */
export function hqRouterJevCall(
  key: string,
  fetcher: typeof fetch = fetch
): (body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown> {
  return async (body, signal) => {
    const response = await fetcher(HQ_ROUTER_JEV_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'X-Title': 'Orca+ router'
      },
      body: JSON.stringify(body),
      signal
    })
    if (!response.ok) {
      throw new Error(`Jev answered ${response.status}`)
    }
    return response.json()
  }
}

/** `OPENROUTER_API_KEY` from Orca+'s environment, else from the env file the settings name. */
export function hqRouterKey(
  env: Record<string, string | undefined>,
  keyFile: string | null | undefined,
  read: (path: string) => string | null
): string | null {
  const fromEnv = env.OPENROUTER_API_KEY?.trim()
  if (fromEnv) {
    return fromEnv
  }
  const text = keyFile ? read(keyFile) : null
  const line = text
    ?.split('\n')
    .map((entry) => entry.trim())
    .find((entry) => /^(export\s+)?OPENROUTER_API_KEY=/.test(entry))
  const value = line
    ?.replace(/^(export\s+)?OPENROUTER_API_KEY=/, '')
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
  return value || null
}

const MARK_LOG_SEEN_MAX = 2_000
const markLogSeen = new Set<string>()

/** One line in logs/hq-router.log per 👾 mark and outcome — a poll every half minute repeats none. */
export function hqRouterMarkLine(
  key: string,
  outcome: string,
  write: (line: string) => void,
  now: number,
  seen: Set<string> = markLogSeen
): void {
  const id = `${key} ${outcome}`
  if (seen.has(id)) {
    return
  }
  if (seen.size >= MARK_LOG_SEEN_MAX) {
    seen.clear()
  }
  seen.add(id)
  write(`${new Date(now).toISOString()} 👾 ${key} ${outcome}\n`)
}

/** A ts for pasted text: Slack's shape, unique even for two pastes in the same millisecond. */
export function hqRouterTextTs(now: number, seq: number): string {
  return `${Math.floor(now / 1000)}.${String(now % 1000).padStart(3, '0')}${String(seq % 1000).padStart(3, '0')}`
}

/** The draft for text pasted into the router: no Slack message, the author from «Name wrote:». */
export function hqRouterTextDraft(text: string, now: number, seq: number): HqIntakeDraft {
  return {
    channel: HQ_ROUTER_TEXT_CHANNEL,
    ts: hqRouterTextTs(now, seq),
    threadTs: null,
    author: hqRouterPasteAuthor(text) ?? 'Pasted text',
    authorSlackId: null,
    venue: 'channel',
    text: text.slice(0, HQ_INTAKE_TEXT_MAX),
    links: [...new Set(text.match(/https?:\/\/[^\s<>"')]+/g) ?? [])],
    files: [],
    permalink: null,
    at: now
  }
}
