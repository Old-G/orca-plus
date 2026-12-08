// Custom build (router v4 T1, owner 08.12): the router's gold set — every 👾 in router_log with the chat
// the owner's own outcome says was right, one JSON line per mark, for `router-offline-eval.mjs --replay`.
//   sent / paste → the chat it went to (confirmed)
//   sent-first / auto → the router's own send, no owner's word: `router-sent`, no gold
//   other (the owner sent it elsewhere) → his chat; a chat opened after the mark → `new` (corrected / corrected-new)
//   gone (mark removed, the answer went another way) → the chat the thread was sent to, if any (gone-bound)
//   cancelled / skipped / open → no gold (kept with `gold: null`, never scored)
// Chats the router sent it to that answered «not mine» go to `not`. Ids only — no message text: the replay
// reads the text from the database. Reads the live file read-only.
// Usage: node scripts/router-gold.mjs --out <gold.jsonl> [--db <orca-plus-pulse.db>] [--since <ISO date>]
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { LIVE_DB, norm } from './router-snapshot.mjs'

const args = process.argv.slice(2)
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
const out = flag('--out')
if (!out) {
  throw new Error('usage: router-gold.mjs --out <gold.jsonl> [--db <path>] [--since <ISO date>]')
}
const since = flag('--since') ? Date.parse(flag('--since')) : 0
const db = new DatabaseSync(flag('--db') ?? LIVE_DB, { readOnly: true })
const one = (sql, ...params) => db.prepare(sql).get(...params)
const all = (sql, ...params) => db.prepare(sql).all(...params)

const openedAt = (id) =>
  one(
    'SELECT opened_at FROM sessions WHERE session_id = ? OR session_id = ? OR session_id = ?',
    id,
    `claude_${id.replaceAll('-', '_')}`,
    `codex_${id.replaceAll('-', '_')}`
  )?.opened_at ?? null
// A chat the owner picked that did not exist at the mark: the right answer was «a new chat».
const goldOf = (chat, at) => {
  if (!chat || chat === 'new') {
    return chat
  }
  const opened = openedAt(chat)
  return opened !== null && opened > at ? 'new' : chat
}

// Why not sent-first / auto (Codex 08.12): the router writes those by itself with no owner's word — a guess
// scored against itself. They stay as `router-sent` lines with no gold until the owner answers.
const CONFIRMED = new Set(['sent', 'paste'])
const ROUTER_ONLY = new Set(['sent-first', 'auto'])
const ROUTER_REASONS = new Set(['no-chat-project', 'no-chat-hq'])
// Codex 08.12: the marked message as the intake saw it (T2), for a 👾 the ledger never kept.
const markOf = (channel, ts) => {
  try {
    const row = one(
      "SELECT thread_ts, detail FROM chat_events WHERE kind = 'mark' AND channel = ? AND ts = ? ORDER BY id LIMIT 1",
      channel,
      ts
    )
    const detail = row ? JSON.parse(row.detail ?? '{}') : null
    return detail ? { ...detail, threadTs: row.thread_ts ?? null } : null
  } catch {
    return null // a database from before the chat event log
  }
}
const lines = []
for (const row of all('SELECT * FROM router_log WHERE at >= ? ORDER BY at', since)) {
  const [, channel, ts] = row.key.split(':')
  const message = one(
    'SELECT c.key, c.session_id, m.author_id, m.at FROM conversation_messages m JOIN conversations c ' +
      'ON c.id = m.conversation_id WHERE m.ts = ? AND c.key LIKE ? LIMIT 1',
    ts,
    `slack:${channel}:%`
  )
  const marked = message ? null : markOf(channel, ts)
  // Codex r2: a marked reply the ledger never kept — its thread's conversation by the mark's root.
  const conv =
    message?.key ??
    (marked?.threadTs
      ? (one('SELECT key FROM conversations WHERE key = ?', `slack:${channel}:${marked.threadTs}`)
          ?.key ?? null)
      : null)
  const root = conv ? conv.split(':')[2] : null
  let gold = null
  let label = row.outcome ?? 'open'
  let goldChat = null
  if (row.how === 'new-mark') {
    // A 🆕 is the owner's own word, not a route; the replay is of ongoing work.
    label = 'new-mark'
  } else if (row.outcome === 'other' && (row.reason ?? '').startsWith('not-mine')) {
    // The router passed it to a runner-up after a «not mine» — no owner answer yet.
    label = 'provisional'
  } else if (
    ROUTER_ONLY.has(row.outcome) ||
    // Codex r2: an automatic new-chat start logs `other` with its own reason — the router's, not his.
    (row.outcome === 'other' && ROUTER_REASONS.has(row.reason ?? ''))
  ) {
    goldChat = norm(row.chosen ?? null)
    label = 'router-sent'
  } else if (row.chosen && (CONFIRMED.has(row.outcome) || row.outcome === 'other')) {
    goldChat = norm(row.chosen)
    gold = goldOf(goldChat, row.at)
    label = row.outcome === 'other' ? (gold === 'new' ? 'corrected-new' : 'corrected') : 'confirmed'
  } else if (row.outcome === 'gone') {
    goldChat = norm(row.chosen ?? message?.session_id ?? null)
    gold = goldOf(goldChat, row.at)
    label = gold ? 'gone-bound' : 'gone'
  }
  const not = all(
    'SELECT chat FROM router_sends WHERE key = ? AND refused_at IS NOT NULL',
    row.key
  ).map((send) => norm(send.chat))
  lines.push(
    JSON.stringify({
      key: row.key,
      at: row.at,
      channel,
      ts,
      threadTs:
        root && root !== ts
          ? root
          : marked?.threadTs && marked.threadTs !== ts
            ? marked.threadTs
            : null,
      conv,
      authorId: message?.author_id ?? marked?.authorId ?? null,
      msgAt: message?.at ?? marked?.msgAt ?? null,
      venue:
        channel === 'note' || channel === 'text'
          ? channel
          : channel.startsWith('D')
            ? 'dm'
            : channel.startsWith('G')
              ? 'group'
              : 'channel',
      logged: {
        how: row.how,
        target: norm(row.target),
        top: JSON.parse(row.top ?? '[]').map(norm),
        auto: row.auto === 1,
        autoClass: row.auto_class ?? null,
        outcome: row.outcome ?? null,
        reason: row.reason ?? null
      },
      gold,
      goldChat,
      label,
      not
    })
  )
}
// Router v4 T5: the owner's «Wrong chat» edits (chat_events route_fix). Laid over the line made from
// router_log above for the same mark — only the answer changes (gold, goldChat, label); the conversation, the
// refusals and the outcome stay as the ledger says. A mark no longer in router_log takes the event's own line,
// built by the same lookup. A 🆕 stays out of scoring: its event carries no gold line.
let fixed = 0
try {
  for (const event of all("SELECT detail FROM chat_events WHERE kind = 'route_fix' ORDER BY id")) {
    const line = JSON.parse(event.detail ?? '{}').gold
    if (!line?.key || !line.gold || (line.at ?? 0) < since) {
      continue
    }
    const at = lines.findIndex((entry) => JSON.parse(entry).key === line.key)
    if (at === -1) {
      lines.push(JSON.stringify({ ...line, fixed: true }))
    } else {
      const kept = JSON.parse(lines[at])
      // A withdrawal or skip after the fix clears the answer: the ledger's later word wins (Codex r2).
      if (kept.label === 'new-mark' || ['cancelled', 'skipped'].includes(kept.logged.outcome)) {
        continue
      }
      lines[at] = JSON.stringify({
        ...kept,
        gold: goldOf(line.goldChat, kept.at),
        goldChat: line.goldChat,
        label: goldOf(line.goldChat, kept.at) === 'new' ? 'corrected-new' : 'corrected',
        // The owner's own edit: the replay keeps it even over a router-written outcome.
        fixed: true
      })
    }
    fixed += 1
  }
} catch {
  // a database from before the chat event log has no route_fix
}
writeFileSync(out, `${lines.join('\n')}\n`)
console.log(`gold ${lines.length} marks → ${out}`)
// Why from the rows: the owner's edits above relabel lines after the first count (Codex r2).
const byLabel = {}
for (const line of lines) {
  const { label } = JSON.parse(line)
  byLabel[label] = (byLabel[label] ?? 0) + 1
}
console.log(
  `by label ${JSON.stringify(byLabel)}${fixed ? `; ${fixed} owner edits from route_fix` : ''}`
)
console.log(`scored (gold set) ${lines.filter((line) => JSON.parse(line).gold).length}`)
