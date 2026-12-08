// Custom build (router v4 T5, owner 08.12): «Wrong chat» as a lesson. When the owner sends a 👾 to a chat
// other than the one the router offered, the chat event log gets one `route_fix` event — the chat that was
// offered, the chat he chose, and the gold-set line for that mark (the same shape `scripts/router-gold.mjs`
// writes: label corrected, or corrected-new for a chat opened after the mark) — so the replay learns from
// his edits. It only records: the route, the send and the binding are not touched, and a failure warns.
import { appendChatEvent } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'

/** The id as the gold set and the replay write it: no `claude_` / `codex_` prefix, dashes for underscores. */
const norm = (id: string): string => id.replace(/^(claude|codex)_/, '').replaceAll('_', '-')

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

/** The gold-set line for a card the owner re-pointed, or null when the router never logged the mark. */
export function routeFixGoldLine(
  core: PulseCore,
  key: string,
  chosen: string,
  reason: string | null
): Record<string, unknown> | null {
  const row = core.db.prepare('SELECT * FROM router_log WHERE key = ?').get(key)
  if (!row) {
    return null
  }
  const [, channel = '', ts = ''] = key.split(':')
  const place = core.db
    .prepare(
      'SELECT thread_ts, detail FROM chat_events WHERE kind = ? AND channel = ? AND ts = ? ORDER BY id LIMIT 1'
    )
    .get('mark', channel, ts)
  let mark: Record<string, unknown> = {}
  try {
    mark = JSON.parse(typeof place?.detail === 'string' ? place.detail : '{}') as Record<
      string,
      unknown
    >
  } catch {
    // a mark with an unreadable detail only loses its author
  }
  const threadTs = place?.thread_ts ? String(place.thread_ts) : null
  const gold = goldChatOf(core, chosen, Number(row.at))
  return {
    key,
    at: Number(row.at),
    channel,
    ts,
    threadTs,
    conv: threadTs || ts ? `slack:${channel}:${threadTs ?? ts}` : null,
    authorId: typeof mark.authorId === 'string' ? mark.authorId : null,
    msgAt: typeof mark.msgAt === 'number' ? mark.msgAt : null,
    venue:
      typeof mark.venue === 'string'
        ? mark.venue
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
      outcome: 'other',
      reason: reason ?? (row.reason ? String(row.reason) : null)
    },
    gold,
    goldChat: norm(chosen),
    label: gold === 'new' ? 'corrected-new' : 'corrected',
    not: []
  }
}

/** The owner's pick differs from the offered chat: one `route_fix` event with the chats and the gold line. */
export function routeFixChatEvent(
  core: PulseCore,
  input: { key: string; was: string; chosen: string; at: number; reason?: string | null }
): void {
  try {
    const goldLine = routeFixGoldLine(core, input.key, input.chosen, input.reason ?? null)
    appendChatEvent(core, {
      kind: 'route_fix',
      at: input.at,
      sessionId: input.chosen,
      otherSessionId: input.was === 'new' ? null : input.was,
      ref: input.key,
      detail: { was: input.was, chosen: input.chosen, gold: goldLine },
      dedupe: `route_fix:${input.key}:${input.chosen}:${input.at}`
    })
  } catch (error) {
    console.warn('[router-fix] route_fix failed', input.key, error)
  }
}
