import type { OgeVerifyContext } from '../../kernel/part'
import { openPulse } from '../../read-orca/pulse-source'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const percent = (part: number, whole: number): string =>
  whole === 0 ? '0' : ((part / whole) * 100).toFixed(1)

/** `WORKS mine/live`: Orca+'s works that OGE holds under the same id, with their plan read. */
export function verifyWorks({ tx, pulseDb }: OgeVerifyContext): string[] {
  const pulse = openPulse(pulseDb)
  let live: { id: string; key: string }[]
  try {
    live = pulse
      .prepare('SELECT h.work_id, h.plan_key FROM hq_work h JOIN works w ON w.key = h.plan_key')
      .all()
      .map((row) => ({ id: String(row.work_id), key: String(row.plan_key) }))
  } finally {
    pulse.close()
  }
  const mine = live.filter(
    ({ id, key }) =>
      tx.all(
        'SELECT 1 FROM work w JOIN works_plan p ON p.work_id = w.id WHERE w.id = ? AND w.key = ?',
        id,
        key
      ).length > 0
  )
  const count = (query: string, ...values: number[]): number =>
    Number(tx.all(query, ...values)[0]?.n)
  const newest = count('SELECT MAX(last_activity_at) AS n FROM chat')
  const recent = `FROM chat c LEFT JOIN works_chat w ON w.chat = c.id WHERE c.last_activity_at >= ${newest - WEEK_MS}`
  const chats = count(`SELECT COUNT(*) AS n ${recent}`)
  const own = count(`SELECT COUNT(*) AS n ${recent} AND w.via = 'own'`)
  const found = count(`SELECT COUNT(*) AS n ${recent} AND w.via <> 'own'`)
  const via = tx
    .all(`SELECT w.via, COUNT(*) AS n ${recent} AND w.via <> 'own' GROUP BY 1 ORDER BY 2 DESC`)
    .map((row) => `${row.via}=${row.n}`)
  const placed = (['wait', 'approval', 'message'] as const).map((table) => {
    const where = table === 'message' ? "WHERE direction = 'out'" : "WHERE id <> ''"
    const all = count(`SELECT COUNT(*) AS n FROM ${table} ${where}`)
    const has = count(`SELECT COUNT(*) AS n FROM ${table} ${where} AND work_id IS NOT NULL`)
    const plan = count(
      `SELECT COUNT(*) AS n FROM ${table} ${where} AND work_id IN (SELECT id FROM work)`
    )
    return `PLACED ${table} ${has}/${all} plan=${plan}`
  })
  const threads = count('SELECT COUNT(DISTINCT thread) AS n FROM works_trace')
  const threadsFound = count(
    "SELECT COUNT(*) AS n FROM link WHERE from_type = 'thread' AND rel = 'belongs_to' AND source LIKE 'works:%'"
  )
  const [led, former] = [
    count('SELECT COUNT(DISTINCT work_id) AS n FROM works_lead'),
    count('SELECT COUNT(*) AS n FROM works_lead WHERE until IS NOT NULL')
  ]
  return [
    `WORKS ${mine.length}/${live.length} led=${led} former_leads=${former}`,
    `COVER works=${mine.length} chats_found=${percent(found, chats)}% own=${percent(own, chats)}% chats=${chats} unplaced=${chats - found - own}`,
    `VIA ${via.join(' ')}`,
    ...placed,
    `THREADS with_our_chat=${threads} plan=${threadsFound}`,
    `REPLACED ${count("SELECT COUNT(*) AS n FROM link WHERE rel = 'replaces' AND source LIKE 'works:%'")}`
  ]
}
