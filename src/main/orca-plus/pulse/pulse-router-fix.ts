// Custom build (router v4 T5, owner 08.12): «Wrong chat» as a lesson. When the owner sends a 👾 to a chat
// other than the one that had it, the chat event log gets one `route_fix` event — the chat that had it (the
// router's last live send, else its offer), the router's offer, the chat he chose, and the gold-set line for
// that mark (the shape `scripts/router-gold.mjs` writes: label corrected, or corrected-new for a chat opened
// after the mark) — so the replay learns from his edits. A 🆕 is his own word, not a route: no gold line.
// It only records: the route, the send and the binding are not touched, and a failure warns.
import { appendChatEvent } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'
import { markedMessageOf } from './pulse-router-marked'

/** The id as the gold set and the replay write it: no `claude_` / `codex_` prefix, dashes for underscores. */
const norm = (id: string): string => id.replace(/^(claude|codex)_/, '').replaceAll('_', '-')

type Row = Record<string, unknown>

function goldChatOf(core: PulseCore, chosen: string, markAt: number): string {
  if (chosen === 'new') {
    return 'new'
  }
  const opened = core.db
    .prepare('SELECT opened_at FROM sessions WHERE session_id IN (?, ?, ?)')
    .get(chosen, `claude_${chosen.replaceAll('-', '_')}`, `codex_${chosen.replaceAll('-', '_')}`)
  return opened && Number(opened.opened_at) > markAt ? 'new' : norm(chosen)
}

function jsonList(text: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(typeof text === 'string' ? text : '[]')
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** The chat that had the card when the owner chose: the router's last send no chat refused before then,
 *  else the chat it offered. Why not router_log.target alone: after a «not mine» A→B the card is B's. */
export function routeHolderOf(core: PulseCore, key: string, offered: string, at: number): string {
  const sent = core.db
    .prepare(
      'SELECT chat FROM router_sends WHERE key = ? AND at <= ? AND refused_at IS NULL ORDER BY at DESC, rowid DESC LIMIT 1'
    )
    .get(key, at)
  return sent ? String(sent.chat) : offered
}

/** The gold-set line for a card the owner re-pointed — found the way the script finds it (the message in
 *  its conversation, the chats that refused it) — or null for a 🆕 or a mark the router never logged. */
export function routeFixGoldLine(core: PulseCore, key: string, chosen: string): Row | null {
  const row = core.db.prepare('SELECT * FROM router_log WHERE key = ?').get(key)
  if (!row || row.how === 'new-mark') {
    return null
  }
  const [, channel = '', ts = ''] = key.split(':')
  const message = core.db
    .prepare(
      'SELECT c.key, m.author_id, m.at FROM conversation_messages m JOIN conversations c ' +
        'ON c.id = m.conversation_id WHERE m.ts = ? AND c.key LIKE ? LIMIT 1'
    )
    .get(ts, `slack:${channel}:%`)
  const conv = message?.key ? String(message.key) : null
  const root = conv ? conv.split(':')[2] : null
  // Codex 08.12: a reply the ledger never kept still has its author and thread on the 👾 event.
  const marked = message ? null : markedMessageOf(core, channel, ts)
  const not = core.db
    .prepare('SELECT chat FROM router_sends WHERE key = ? AND refused_at IS NOT NULL')
    .all(key)
    .map((send) => norm(String(send.chat)))
  const gold = goldChatOf(core, chosen, Number(row.at))
  return {
    key,
    at: Number(row.at),
    channel,
    ts,
    threadTs: root && root !== ts ? root : (marked?.threadTs ?? null),
    conv,
    authorId: message?.author_id ? String(message.author_id) : (marked?.authorId ?? null),
    msgAt: message?.at != null ? Number(message.at) : (marked?.msgAt ?? null),
    venue:
      channel === 'note' || channel === 'text'
        ? channel
        : channel.startsWith('D')
          ? 'dm'
          : channel.startsWith('G')
            ? 'group'
            : 'channel',
    logged: {
      how: String(row.how),
      target: norm(String(row.target)),
      top: jsonList(row.top).map(norm),
      auto: Number(row.auto) === 1,
      autoClass: row.auto_class ? String(row.auto_class) : null,
      outcome: row.outcome ? String(row.outcome) : 'other',
      reason: row.reason ? String(row.reason) : null
    },
    gold,
    goldChat: norm(chosen),
    label: gold === 'new' ? 'corrected-new' : 'corrected',
    not
  }
}

/** The owner's pick differs from the chat that had the card: one `route_fix` event with the chats and the
 *  gold line. Nothing when he kept the chat that had it. */
export function routeFixChatEvent(
  core: PulseCore,
  input: { key: string; offered: string; chosen: string; at: number; reason?: string | null }
): void {
  try {
    const was = routeHolderOf(core, input.key, input.offered, input.at)
    // Why the last fix: a retried «Wrong chat» to the same chat is no new correction, but B, C, then B
    // again is (Codex r3) — so the time stays in the dedupe and only a repeat of the latest fix is dropped.
    const last = core.db
      .prepare(
        "SELECT session_id FROM chat_events WHERE kind = 'route_fix' AND ref = ? ORDER BY id DESC LIMIT 1"
      )
      .get(input.key)
    if (was === input.chosen || (last && String(last.session_id) === input.chosen)) {
      return
    }
    appendChatEvent(core, {
      kind: 'route_fix',
      at: input.at,
      sessionId: input.chosen,
      otherSessionId: was === 'new' ? null : was,
      ref: input.key,
      detail: {
        was,
        offered: input.offered,
        chosen: input.chosen,
        reason: input.reason ?? null,
        gold: routeFixGoldLine(core, input.key, input.chosen)
      },
      dedupe: `route_fix:${input.key}:${input.chosen}:${input.at}`
    })
  } catch (error) {
    console.warn('[router-fix] route_fix failed', input.key, error)
  }
}
