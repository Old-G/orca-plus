// Router day count (read-only): for one day (Asia/Jerusalem) prints how many cards the router decided and
// how many of those the owner changed, from the live pulse DB (router_log, router_sends, sessions, and
// chat_events route_fix as a cross-check). The DB is opened with `sqlite3 -readonly`, nothing is written.
// The definition lives in src/shared/hq-router-day-count.ts. A change is counted from router_log alone
// (one row per card, so once); route_fix events are only compared: route_fix_not_counted = 👾 re-points
// of the day whose card the log does not call a change (a 🆕, or a chat opened after the mark).
// Usage: node node_modules/tsx/dist/cli.mjs scripts/hq-router-day-count.ts [day=today] [db path]
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { countRouterDay, dayBounds, type RouterDayRow } from '../src/shared/hq-router-day-count'

const day =
  process.argv[2] ??
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())
const db =
  process.argv[3] ?? join(homedir(), 'Library/Application Support/orca-plus/orca-plus-pulse.db')
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  throw new Error('usage: hq-router-day-count.ts [YYYY-MM-DD] [db path]')
}
const [from, to] = dayBounds(day)

function query<T>(sql: string): T[] {
  const out = execFileSync('sqlite3', ['-readonly', '-json', db, sql], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  return out.trim() ? (JSON.parse(out) as T[]) : []
}

const rows = query<RouterDayRow>(
  `SELECT l.key, l.at, l.how, l.target, l.chosen, l.outcome, l.reason,
    (SELECT s.opened_at FROM sessions s WHERE s.session_id IN (l.chosen,
      'claude_' || replace(l.chosen, '-', '_'), 'codex_' || replace(l.chosen, '-', '_'))) AS chosenOpenedAt,
    (SELECT chat FROM router_sends r WHERE r.key = l.key AND r.refused_at IS NULL
      ORDER BY r.at DESC, r.rowid DESC LIMIT 1) AS lastSend
   FROM router_log l WHERE l.at >= ${from} AND l.at < ${to} ORDER BY l.at`
)
const count = countRouterDay(rows)
const changed = new Set(count.changes.map((c) => c.row.key))
const fixes = query<{ ref: string }>(
  `SELECT DISTINCT ref FROM chat_events WHERE kind = 'route_fix' AND at >= ${from} AND at < ${to}`
)
const clock = (ms: number): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).format(new Date(ms))

console.log(`day=${day} window=${new Date(from).toISOString()}..${new Date(to).toISOString()}`)
console.log(`router_decisions=${count.decisions}`)
console.log(`owner_changed=${count.changed}`)
console.log(`skipped=${count.skipped}`)
console.log(`gone=${count.gone}`)
console.log(`chat_refused=${count.chat_refused}`)
console.log(`agreed=${count.agreed}`)
console.log(`cancelled=${count.cancelled}`)
console.log(`router_started=${count.router_start}`)
console.log(`open=${count.open}`)
console.log(`route_fix_events=${fixes.length}`)
console.log(`route_fix_not_counted=${fixes.filter((f) => !changed.has(f.ref)).length}`)
for (const { row, why } of count.changes) {
  const opened = row.chosenOpenedAt === null ? 'chat unknown' : why
  console.log(
    `change ${clock(row.at)} ${row.how} ${row.target.slice(0, 8)} -> ${(row.chosen ?? '-').slice(0, 8)} reason=${row.reason ?? '-'} (${opened}) ${row.key}`
  )
}
