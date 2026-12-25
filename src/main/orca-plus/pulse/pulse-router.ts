// Custom build (hq-router, plan router T1): what the router reads from Orca+'s own records — which
// chat sent the message someone answers (by a footer's id or ref, by the thread, by a link to it), the
// chat that carries on for it now and its Lead, the chat a thread was already sent to, and where the
// owner sent this person's messages before. Read only.
import { routerChatName, routerClosedCards, routerSlackPlace } from './pulse-router-feed'
import { readOutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import { ourSend, type OwnSendLookup } from './pulse-own-sends'
import type { HqCrumbFooter, HqRouterCrumb } from '../../../shared/hq-router-crumb'
import { hqCrumbChatId } from '../../../shared/hq-router-crumb'
import {
  approvedWorkOf,
  bindChosenThread,
  bindSentMessage,
  cardRouteOf,
  liveChatOf,
  logRoute,
  ownerTaskOf,
  routerBindingFor,
  saveCardRoute,
  senderWorkOf,
  taskOfChat,
  type RouterBinding,
  type RouterCardRoute,
  type RouterLogEntry
} from './pulse-router-graph'
import {
  autoSentTo,
  ownerClosedAuto,
  routerAutoSettled,
  cancelAutoOutcome,
  logChoice,
  logOutcome,
  reconcileRouterOutcomes,
  reopenAutoOutcome,
  rewriteAutoOutcome,
  routerAutoRecords,
  routerStats,
  unmarkAutoRoute
} from './pulse-router-outcomes'
import type { PulseCore } from './pulse-core'
import { routerSendsApi } from './pulse-router-sends'
import { routerAnswerMarksApi } from './pulse-router-answer-marks'
import { routerEngineLogApi } from './pulse-router-engine-log'
import { leadOfChat } from './pulse-chat-supervision'
import { answerEdited, answerTarget } from './pulse-reply-target'
import {
  chatsToOpen,
  guessedLeadOf,
  isClosed,
  placeOf,
  roleOf,
  type HqChatToOpen
} from './pulse-router-succession'
import { routerRoomReads } from './pulse-router-room'
import { routerPersonTopics } from './pulse-router-topics'
import { routerThreadState } from './pulse-router-thread-state'

export { leadOfChat }
const HISTORY_MAX = 5

/** The session ids a footer's short id may name (a chat's id cut to 8 hex). */
function sessionsByShortId(core: PulseCore, chatId: string): string[] {
  if (!/^[0-9a-f]{8}$/.test(chatId)) {
    return []
  }
  // Why LIKE on both spellings: older chats are `claude_<uuid with _>`, newer ones a bare uuid.
  return core.db
    .prepare(
      'SELECT session_id FROM sessions WHERE session_id LIKE ? OR session_id LIKE ? OR session_id LIKE ? ' +
        'ORDER BY opened_at DESC'
    )
    .all(`${chatId}%`, `claude_${chatId}%`, `codex_${chatId}%`)
    .map((row) => String(row.session_id))
    .filter((id) => hqCrumbChatId(id) === chatId)
}

/** The chat that sent the approved message with this footer ref. */
function senderByRef(core: PulseCore, ref: string): string | null {
  const row = core.db
    .prepare(
      "SELECT context FROM decisions WHERE kind = 'approval' AND json_extract(context, '$.ref') = ? " +
        'ORDER BY decided_at DESC LIMIT 1'
    )
    .get(ref)
  const sent = row ? readOutgoingSentContext(safeJson(String(row.context ?? ''))) : null
  return sent?.agentSessionId ?? null
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The chat that sent one of our Slack messages, by the message's ts (a link to it, a thread root). */
function senderOfMessage(core: PulseCore, channel: string, ts: string): string | null {
  const row = core.db
    .prepare(
      'SELECT m.session_id, m.decision_id FROM conversation_messages m JOIN conversations c ' +
        "ON c.id = m.conversation_id WHERE m.direction = 'out' AND m.ts = ? AND c.key LIKE ? LIMIT 1"
    )
    .get(ts, `slack:${channel}:%`)
  return row ? sessionOfOut(core, row) : null
}

export function sessionOfOut(
  core: PulseCore,
  row: { session_id?: unknown; decision_id?: unknown }
): string | null {
  if (typeof row.session_id === 'string' && row.session_id) {
    return row.session_id
  }
  if (typeof row.decision_id !== 'string' || !row.decision_id) {
    return null
  }
  const decision = core.db
    .prepare('SELECT context FROM decisions WHERE id = ?')
    .get(row.decision_id)
  return decision
    ? (readOutgoingSentContext(safeJson(String(decision.context ?? '')))?.agentSessionId ?? null)
    : null
}

/** The chat behind our latest approved message in this thread before `beforeMs`. */
function senderInThread(
  core: PulseCore,
  channel: string,
  threadTs: string,
  beforeMs: number
): string | null {
  const row = core.db
    .prepare(
      'SELECT m.session_id, m.decision_id FROM conversation_messages m JOIN conversations c ' +
        "ON c.id = m.conversation_id WHERE c.key = ? AND m.direction = 'out' AND m.decision_id IS NOT NULL " +
        'AND m.at <= ? ORDER BY m.at DESC LIMIT 1'
    )
    .get(`slack:${channel}:${threadTs}`, beforeMs)
  if (row) {
    return sessionOfOut(core, row)
  }
  // Why: a message sent before the ledger saw the thread is only in the approval history.
  const sent = core.db
    .prepare(
      "SELECT context FROM decisions WHERE kind = 'approval' AND outcome <> 'rejected' AND " +
        "json_extract(context, '$.targetId') = ? AND json_extract(context, '$.threadTs') = ? AND " +
        'decided_at <= ? ORDER BY decided_at DESC LIMIT 1'
    )
    .get(channel, threadTs, beforeMs)
  return sent
    ? (readOutgoingSentContext(safeJson(String(sent.context ?? '')))?.agentSessionId ?? null)
    : null
}

/**
 * Custom build (router v2 T1, owner 28.11): the registry of a work — the chat carrying it now (its
 * handoffs and Lead→Lead hand-overs followed); once that chat is closed, the work's Lead; with no live
 * Lead either, nothing, and the router's card asks the owner.
 */
export function routerWorkTarget(
  core: PulseCore,
  work: string,
  title: string | null = null
): HqRouterCrumb {
  const live = liveChatOf(core, work)
  const lead = leadOfChat(core, live)
  const liveLead = lead && lead !== live && !isClosed(core, lead) ? lead : null
  const chat = isClosed(core, live) ? null : live
  // Router v3 T3: nothing of the work is open — the router may take the project's one live chat.
  const place = chat || liveLead ? null : placeOf(core, live)
  return { chat, lead: liveLead, chatTitle: title, ...(place ? { place } : {}) }
}

/** The work a footer's `w` id names: the session it cuts to, as the head of its chain. */
function workByShortId(core: PulseCore, workId: string): string | null {
  const session = sessionsByShortId(core, workId)[0]
  return session ? taskOfChat(core, session) : null
}

function crumbFor(
  core: PulseCore,
  sender: string | null,
  title: string | null
): HqRouterCrumb | null {
  if (!sender) {
    return null
  }
  // Why the task, not the sender: a one-off chat writes for its parent's task (variant b, 26.11).
  return routerWorkTarget(core, ownerTaskOf(core, sender), title)
}

export type HqRouterCrumbLookup = {
  /** Footers found in the message, in what it quotes, or in the message it answers; newest first. */
  footers: readonly HqCrumbFooter[]
  channel: string
  /** The thread's root when the message is a reply. */
  threadTs: string | null
  /** Our message the text links to, when it links one. */
  linked: { channel: string; ts: string } | null
  at: number
}

/**
 * Custom build (hq-router crumbs): the crumb for a message — a footer's id or ref, else the chat behind a
 * linked message of ours, else our latest message in the same thread. Null when nothing ties it to us.
 */
export function routerCrumb(core: PulseCore, lookup: HqRouterCrumbLookup): HqRouterCrumb | null {
  for (const footer of lookup.footers) {
    // Why first (router v2 T1): a `w` footer names the work itself, as the owner confirmed it.
    const work = footer.workId ? workByShortId(core, footer.workId) : null
    if (work) {
      return routerWorkTarget(core, work, footer.chatTitle)
    }
    const sender =
      (footer.chatId ? sessionsByShortId(core, footer.chatId)[0] : null) ??
      (footer.ref ? senderByRef(core, footer.ref) : null)
    if (sender) {
      return crumbFor(core, sender, footer.chatTitle)
    }
  }
  if (lookup.linked) {
    const sender = senderOfMessage(core, lookup.linked.channel, lookup.linked.ts)
    if (sender) {
      return crumbFor(core, sender, null)
    }
  }
  if (lookup.threadTs) {
    return crumbFor(core, senderInThread(core, lookup.channel, lookup.threadTs, lookup.at), null)
  }
  return null
}

/** The live chat a Slack thread was already sent to, when it was. */
export function routerBoundChat(core: PulseCore, conversationKey: string): string | null {
  const row = core.db
    .prepare('SELECT session_id FROM conversations WHERE key = ? AND session_id IS NOT NULL')
    .get(conversationKey)
  return row && typeof row.session_id === 'string' ? liveChatOf(core, row.session_id) : null
}

/**
 * Custom build (A8, 28.11): the open chat already carrying a card's work — what «To work» opens instead of
 * starting a new chat. A Slack thread sent before goes to the chat it was sent to; any chat the card names
 * goes to the chat carrying its work now (handoffs followed). A closed chat, or none, is null: the picker
 * then offers a new chat as before.
 */
export function routerLiveChatForCard(
  core: PulseCore,
  input: { key?: string | null; sessionId?: string | null }
): string | null {
  // Why each in turn: a thread bound to a chat that is closed now still has the card's own chat to try.
  for (const named of [
    input.key ? routerBoundChat(core, input.key) : null,
    input.sessionId ?? null
  ]) {
    // Why the registry: it follows handoffs and returns null once the chat is closed.
    const live = named
      ? routerWorkTarget(core, taskOfChat(core, liveChatOf(core, named))).chat
      : null
    if (live) {
      return live
    }
  }
  return null
}

/** The live chats this Slack user's conversations were sent to, newest first. */
export function routerAuthorHistory(core: PulseCore, slackUserId: string): string[] {
  const rows = core.db
    .prepare(
      'SELECT c.session_id, MAX(c.last_at) AS at FROM conversations c JOIN conversation_messages m ' +
        "ON m.conversation_id = c.id WHERE m.direction = 'in' AND m.author_id = ? AND c.session_id IS NOT NULL " +
        'GROUP BY c.session_id ORDER BY at DESC LIMIT 20'
    )
    .all(slackUserId)
  const out: string[] = []
  for (const row of rows) {
    const live = liveChatOf(core, String(row.session_id))
    if (!out.includes(live)) {
      out.push(live)
    }
    if (out.length >= HISTORY_MAX) {
      break
    }
  }
  return out
}

export function pulseRouter(core: () => PulseCore) {
  return {
    ...routerRoomReads(core),
    crumb: (lookup: HqRouterCrumbLookup): HqRouterCrumb | null => routerCrumb(core(), lookup),
    boundChat: (key: string): string | null => routerBoundChat(core(), key),
    liveChatForCard: (input: Parameters<typeof routerLiveChatForCard>[1]): string | null =>
      routerLiveChatForCard(core(), input),
    authorHistory: (slackUserId: string): string[] => routerAuthorHistory(core(), slackUserId),
    topics: (input: Parameters<typeof routerPersonTopics>[1]) => routerPersonTopics(core(), input),
    threadState: (input: Parameters<typeof routerThreadState>[1]) =>
      routerThreadState(core(), input),
    leadOf: (sessionId: string): string | null => leadOfChat(core(), sessionId),
    workTarget: (work: string): HqRouterCrumb => routerWorkTarget(core(), work),
    roleOf: (sessionId: string): string | null => roleOf(core(), sessionId),
    taskOf: (sessionId: string): string => taskOfChat(core(), sessionId),
    ownerTask: (sessionId: string): string => ownerTaskOf(core(), sessionId),
    binding: (input: Parameters<typeof routerBindingFor>[1]): RouterBinding | null =>
      routerBindingFor(core(), input),
    bindSent: (input: Parameters<typeof bindSentMessage>[1]): void =>
      bindSentMessage(core(), input),
    senderWork: (sessionId: string): { work: string; known: boolean } =>
      senderWorkOf(core(), sessionId),
    approvedWork: (call: Parameters<typeof approvedWorkOf>[1]): string | null =>
      approvedWorkOf(core(), call),
    answerTarget: (id: string, ts: string, closed?: boolean) =>
      answerTarget(core(), id, ts, closed),
    answerEdited: (id: string, ts: string): boolean => answerEdited(core(), id, ts),
    liveChat: (work: string): string => liveChatOf(core(), work),
    /** The one chat an 8-character id names; null when it names none or two. */
    chatByShortId: (shortId: string): string | null => {
      const ids = sessionsByShortId(core(), shortId)
      return ids.length === 1 ? ids[0] : null
    },
    chatsToOpen: (sessionId: string): HqChatToOpen[] => chatsToOpen(core(), sessionId),
    guessedLead: (work: string): string | null => guessedLeadOf(core(), work),
    bindChoice: (input: Parameters<typeof bindChosenThread>[1]): void =>
      bindChosenThread(core(), input),
    logRoute: (entry: RouterLogEntry): void => logRoute(core(), entry),
    logChoice: (key: string, chosen: string, at: number, by?: 'owner' | 'router'): void =>
      logChoice(core(), key, chosen, at, by),
    logOutcome: (key: string, input: Parameters<typeof logOutcome>[2]): void =>
      logOutcome(core(), key, input),
    reconcileOutcomes: (now: number): number => reconcileRouterOutcomes(core(), now),
    rewriteAutoOutcome: (key: string, input: Parameters<typeof rewriteAutoOutcome>[2]): void =>
      rewriteAutoOutcome(core(), key, input),
    cancelAutoOutcome: (key: string, at: number): void => cancelAutoOutcome(core(), key, at),
    reopenAutoOutcome: (key: string, reason: string) => reopenAutoOutcome(core(), key, reason),
    unmarkAutoRoute: (key: string, auto = false): void => unmarkAutoRoute(core(), key, auto),
    autoSentTo: (key: string) => autoSentTo(core(), key),
    ownerClosedAuto: (key: string): boolean => ownerClosedAuto(core(), key),
    autoSettled: (key: string): boolean => routerAutoSettled(core(), key),
    // Router not-mine loop (02.12): the router's own sends and refusals, by message.
    ...routerSendsApi(core),
    ourSend: (message: OwnSendLookup): boolean => ourSend(core(), message),
    // Fix 05.12: each 👾 on an answer — settled by a pass, or routed (the answer went before it).
    ...routerAnswerMarksApi(core),
    // Custom build (oge-actions): who had decided, the old router or OGE, at each of the owner's actions.
    ...routerEngineLogApi(core),
    stats: (since: number) => routerStats(core(), since),
    // R5a: the feed lines and thanks of router feedback.
    closedCards: (since: number) => routerClosedCards(core(), since),
    slackPlace: (key: string) => routerSlackPlace(core(), key),
    chatName: (sessionId: string): string => routerChatName(core(), sessionId),
    autoRecords: (since: number) => routerAutoRecords(core(), since),
    cardRoute: (key: string): RouterCardRoute | null => cardRouteOf(core(), key),
    saveCardRoute: (key: string, route: unknown, at: number): void =>
      saveCardRoute(core(), key, route, at)
  }
}
