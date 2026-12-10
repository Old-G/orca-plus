// Custom build (router v4 T1, owner 08.12): why one 👾 went where it went — each signal of the router read
// from Orca+'s own records as of the mark (thread binding, breadcrumb, thread sent before, our question to
// the author, a task ref, the author's topics), the chat each points to, then the logged route, its sends
// and the owner's answer. Read only; `orca hq route explain` prints it.
import { hqRouterRefs } from '../../../shared/hq-router'
import { parseHqCrumbs } from '../../../shared/hq-router-crumb'
import type { HqRouteExplainResult, HqRouteExplainStep } from '../../../shared/hq-route-explain'
import type { PulseCore } from './pulse-core'
import { anchorHintOf } from './pulse-router-anchor-hint'
import { routerBoundChat, routerCrumb, routerWorkTarget } from './pulse-router'
import { routerChatName } from './pulse-router-feed'
import { liveChatOf, routerBindingFor, taskOfChat } from './pulse-router-graph'
import { routerPersonTopics } from './pulse-router-topics'
import { markedMessageOf } from './pulse-router-marked'

type Row = Record<string, unknown>
const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

function parseTop(text: unknown): string[] {
  try {
    const list: unknown = JSON.parse(String(text ?? '[]'))
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** The route the router kept for the card, when it kept one (its «why»). */
function cardWhy(core: PulseCore, key: string): string | null {
  const rest = key.slice('slack:'.length)
  const cardKey = rest.startsWith('note:') ? rest : `hq-intake:${rest}`
  const row = core.db.prepare('SELECT route FROM router_card_routes WHERE key = ?').get(cardKey) as
    | Row
    | undefined
  try {
    const route: unknown = row ? JSON.parse(String(row.route ?? 'null')) : null
    return route && typeof route === 'object' ? str(Reflect.get(route, 'why')) : null
  } catch {
    return null
  }
}

/** Our latest approved message in the thread before the mark (the binding under a later owner choice). */
function approvedBefore(
  core: PulseCore,
  channel: string,
  threadTs: string,
  at: number
): { task: string; chat: string; source: 'approve' | 'choice' } | null {
  const row = core.db
    .prepare(
      "SELECT task, chat FROM router_bindings WHERE channel = ? AND thread_ts = ? AND source = 'approve' " +
        'AND at <= ? ORDER BY at DESC LIMIT 1'
    )
    .get(channel, threadTs, at) as Row | undefined
  return row ? { task: String(row.task), chat: String(row.chat), source: 'approve' } : null
}

/** A work's chat now, else its Lead (the registry the router reads). */
function workChat(core: PulseCore, work: string): string | null {
  const target = routerWorkTarget(core, work)
  return target.chat ?? target.lead
}

export function routerExplain(core: PulseCore, key: string): HqRouteExplainResult {
  const [, channel = '', ts = ''] = key.split(':')
  const log = core.db.prepare('SELECT * FROM router_log WHERE key = ?').get(key) as Row | undefined
  const message = core.db
    .prepare(
      'SELECT c.key, m.author, m.author_id, m.at, m.text FROM conversation_messages m JOIN conversations c ' +
        'ON c.id = m.conversation_id WHERE m.ts = ? AND c.key LIKE ? LIMIT 1'
    )
    .get(ts, `slack:${channel}:%`) as Row | undefined
  // Codex 08.12: a 👾 the ledger never kept — its author, words and thread from the mark event.
  const marked = message || !channel || !ts ? null : markedMessageOf(core, channel, ts)
  const at = log ? Number(log.at) : message ? Number(message.at) : (marked?.msgAt ?? null)
  // Codex r2: the mark's thread root finds the ledger's conversation of the thread, its reply missing.
  const markedConv =
    !message && marked?.threadTs
      ? str(
          (
            core.db
              .prepare('SELECT key FROM conversations WHERE key = ?')
              .get(`slack:${channel}:${marked.threadTs}`) as Row | undefined
          )?.key
        )
      : null
  const conversation = str(message?.key) ?? markedConv
  const root = conversation?.split(':')[2] ?? null
  const threadTs = root && root !== ts ? root : (marked?.threadTs ?? null)
  const authorId = str(message?.author_id) ?? marked?.authorId ?? null
  const steps: HqRouteExplainStep[] = []
  const ids = new Set<string>()
  const step = (signal: string, candidate: string | null, why: string): void => {
    if (candidate) {
      ids.add(candidate)
    }
    steps.push({ signal, candidate, why })
  }

  if (at !== null && conversation) {
    // Why the time check: the owner's choice binding has no «before», and his answer to this very mark
    // binds the thread too — that is the outcome, not a signal the router had.
    const choiceAt = core.db
      .prepare("SELECT at FROM router_bindings WHERE channel = ? AND ts = ? AND source = 'choice'")
      .get(channel, `choice:${root}`) as Row | undefined
    const late = choiceAt && Number(choiceAt.at) > at
    const binding =
      late && root !== null
        ? approvedBefore(core, channel, root, at)
        : routerBindingFor(core, { channel, threadTs: root, linked: null, at })
    step(
      'thread',
      binding ? (binding.source === 'approve' ? workChat(core, binding.task) : binding.chat) : null,
      binding
        ? `${binding.source === 'choice' ? 'the owner chose a chat for this thread' : 'our approved message in this thread'} → work ${binding.task.slice(0, 8)}`
        : late
          ? 'the owner bound this thread only after the mark; no approved message of ours before it'
          : 'no binding of this thread'
    )
    const thread = core.db
      .prepare(
        'SELECT m.text FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id ' +
          'WHERE c.key = ? AND m.at <= ? ORDER BY m.at DESC'
      )
      .all(conversation, at) as Row[]
    const footers = thread.flatMap((row) => parseHqCrumbs(str(row.text)))
    const crumb = routerCrumb(core, { footers, channel, threadTs, linked: null, at })
    step(
      'crumb',
      crumb ? (crumb.chat ?? crumb.lead) : null,
      crumb
        ? crumb.chat
          ? `${footers.length > 0 ? 'a footer' : 'our message in the thread'} came from this work`
          : crumb.lead
            ? 'the sending work is closed; its Lead'
            : 'the sending work and its Lead are closed'
        : footers.length > 0
          ? 'a footer, but no chat matches it'
          : 'no footer, no message of ours before it'
    )
    const bound = routerBoundChat(core, conversation)
    step(
      'bound',
      bound,
      bound ? 'this thread was sent to this chat (now; may be after the mark)' : 'thread never sent'
    )
  }
  if (at !== null && authorId) {
    const asking = core.db
      .prepare(
        'SELECT w.agent_session_id AS sid, w.title FROM waitings w JOIN people p ON p.id = w.person_id ' +
          "WHERE p.slack_user_id = ? AND w.direction = 'on-them' AND w.agent_session_id IS NOT NULL " +
          'AND w.created_at <= ? AND (w.resolved_at IS NULL OR w.resolved_at > ?) ORDER BY w.created_at DESC'
      )
      .all(authorId, at, at) as Row[]
    const chats = [...new Set(asking.map((row) => liveChatOf(core, String(row.sid))))]
    step(
      'question',
      chats.length === 1 ? chats[0] : null,
      chats.length === 0
        ? 'no open question of ours to the author'
        : chats.length === 1
          ? `we asked them: «${String(asking[0].title).slice(0, 80)}»`
          : `${chats.length} chats wait on the author — no single one`
    )
  }
  const text = str(message?.text) ?? marked?.text ?? ''
  const refs = hqRouterRefs(text)
  if (refs.tasks.length + refs.mrs.length + refs.branches.length > 0) {
    const named = refs.tasks
      .map(
        (task) =>
          core.db
            .prepare(
              'SELECT session_id FROM sessions WHERE task_ref = ? AND opened_at <= ? ORDER BY opened_at DESC LIMIT 1'
            )
            .get(task, at ?? Number.MAX_SAFE_INTEGER) as Row | undefined
      )
      .map((row) => (row ? liveChatOf(core, String(row.session_id)) : null))
      .find(Boolean)
    step(
      'ref',
      named ?? null,
      `names ${[...refs.tasks, ...refs.mrs.map((mr) => `!${mr}`), ...refs.branches].join(', ')}`
    )
  }
  if (at !== null && authorId && conversation && /^[DG]/.test(channel)) {
    const topics = routerPersonTopics(core, {
      slackUserId: authorId,
      channel,
      now: at,
      conversationKey: conversation
    })
    step(
      topics.length === 1 ? 'topic' : 'topics',
      topics.length === 1 ? topics[0].chat : null,
      topics.length === 0
        ? 'no open topic with the author'
        : `${topics.length} open topic(s): ${topics
            .slice(0, 3)
            .map((topic) => routerChatName(core, topic.chat))
            .join(', ')}`
    )
  }

  const logged = log
    ? {
        how: String(log.how),
        target: String(log.target),
        top: parseTop(log.top),
        auto: Number(log.auto) === 1,
        autoClass: str(log.auto_class),
        chosen: str(log.chosen),
        outcome: str(log.outcome),
        reason: str(log.reason),
        why: cardWhy(core, key)
      }
    : null
  const sends = (
    core.db
      .prepare('SELECT chat, at, refused_at, reason FROM router_sends WHERE key = ? ORDER BY at')
      .all(key) as Row[]
  ).map((row) => ({
    chat: String(row.chat),
    at: Number(row.at),
    refused: row.refused_at == null ? null : (str(row.reason) ?? 'refused')
  }))
  for (const id of [
    ...(logged ? [logged.target, ...logged.top, ...(logged.chosen ? [logged.chosen] : [])] : []),
    ...sends.map((send) => send.chat)
  ]) {
    ids.add(id)
  }
  const sameWork =
    logged?.chosen && logged.target
      ? logged.chosen === logged.target ||
        (logged.chosen !== 'new' &&
          logged.target !== 'new' &&
          taskOfChat(core, logged.chosen) === taskOfChat(core, logged.target))
      : null
  // Router v4 T3b: the anchor resolver's hint logged at the mark (none for a mark before T3b).
  const anchor = channel && ts ? anchorHintOf(core, channel, ts) : null
  if (anchor?.ok) {
    ids.add(anchor.target)
  }
  const names: Record<string, string> = {}
  for (const id of ids) {
    names[id] = routerChatName(core, id)
  }
  return {
    key,
    // Codex T3b r1: a saved hint is a mark the router saw, even when routing then failed.
    found: !!log || !!message || !!anchor || !!marked,
    at,
    conversation,
    author: str(message?.author) ?? marked?.author ?? null,
    steps,
    logged,
    sends,
    sameWork,
    names,
    anchor
  }
}
