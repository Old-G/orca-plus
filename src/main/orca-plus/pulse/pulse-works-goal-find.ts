// Custom build (pulse-pressed): where the owner said a Lead plan's go quote. The search is a substring
// scan of every outgoing message (`instr`, no index can serve it) — 30 ms per quote on a real base,
// run for every plan on each works sync. A found link is kept for a while; a quote not found yet is
// looked for only in the messages added since, with a whole re-read now and then for edited rows.
import type { PulseCore } from './pulse-core'
import { optionalText } from './pulse-row-fields'

// Why: a forgotten (renamed) mail thread or an edited message shows within this long.
export const GOAL_FIND_FULL_MS = 10 * 60_000
const MAX_ENTRIES = 500

type Found = { link: string | null } | null
type Entry = { found: Found; mark: number; at: number }

const caches = new WeakMap<PulseCore, Map<string, Entry>>()

/** The link of the owner's oldest outgoing message containing `quote`, or null when none does. */
export function findOwnerQuote(
  core: PulseCore,
  quote: string,
  authors: readonly string[],
  mailKey: string,
  now: number = Date.now()
): Found {
  let cache = caches.get(core)
  if (!cache) {
    cache = new Map()
    caches.set(core, cache)
  }
  const key = JSON.stringify([quote, authors, mailKey])
  const hit = cache.get(key)
  const fresh = hit !== undefined && now - hit.at < GOAL_FIND_FULL_MS
  if (fresh && hit.found) {
    return hit.found
  }
  const top = core.db.prepare('SELECT MAX(rowid) AS top FROM conversation_messages').get() as {
    top: number | null
  }
  // Why: after the newest rows are deleted (mail forget) SQLite reuses their rowids; a top below
  // the mark means that happened, so read everything. A reuse up to the mark itself is caught by
  // `>=` (one row re-read); deeper ones wait for the whole re-read within GOAL_FIND_FULL_MS.
  const mark = fresh && (top.top ?? 0) >= hit.mark ? hit.mark : 0
  const byAuthor =
    authors.length > 0 ? ` AND m.author IN (${authors.map(() => '?').join(', ')})` : ''
  const row = core.db
    .prepare(
      'SELECT m.link FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id ' +
        `WHERE m.rowid >= ? AND m.direction = 'out' AND c.key NOT LIKE '${mailKey}' ` +
        `AND instr(m.text, ?) > 0${byAuthor} ORDER BY m.at LIMIT 1`
    )
    .get(mark, quote, ...authors)
  const found: Found = row ? { link: optionalText(row, 'link') } : null
  if (cache.size >= MAX_ENTRIES && !cache.has(key)) {
    cache.clear()
  }
  // Why: an incremental miss keeps its first `at`, so the whole re-read still comes on time.
  cache.set(key, { found, mark: top.top ?? 0, at: fresh && !found ? hit.at : now })
  return found
}
