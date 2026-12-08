// Custom build (hq-router T0, owner 28.11): how each routed card ended — sent, sent by itself, pasted into a
// chat, skipped, gone — kept in router_log beside what the router offered, and the per-class counts
// `orca hq router-stats` prints from it. T4 reads these to decide which class may send by itself.
import type { RouterClassStats } from '../../../shared/hq-router-stats'
import type { PulseCore } from './pulse-core'
import { taskOfTarget } from './pulse-router-graph'
import { journalRouterOutcome } from './pulse-router-feed'
import {
  outcomeChatEvent,
  ownerChoiceChatEvent,
  rewriteChatEvents
} from './pulse-chat-events-writers'

// Why 'sent-first' apart from 'auto' (T5 review): the middle zone's send is the router's guess, not the
// owner's word — kept out of routerAutoRecords, so a gathering class never proves itself on its own sends.
export type RouterOutcome =
  | 'sent'
  | 'auto'
  | 'paste'
  | 'skipped'
  | 'gone'
  | 'sent-first'
  | 'cancelled'

/**
 * How a card ended, once: sent / auto / paste take a chat (chosen); skipped and gone take a reason.
 * A card that ends «sent» to a chat other than the offered one reads «other».
 */
export function logOutcome(
  core: PulseCore,
  key: string,
  input: { outcome: RouterOutcome; at: number; chosen?: string | null; reason?: string | null }
): void {
  const row = core.db
    .prepare('SELECT target, outcome, chosen FROM router_log WHERE key = ?')
    .get(key) as { target: string; outcome: string | null; chosen: string | null } | undefined
  if (!row || row.outcome) {
    return
  }
  const chosen = input.chosen ?? null
  const outcome =
    input.outcome === 'sent' && chosen !== null && chosen !== row.target ? 'other' : input.outcome
  const written = core.db
    .prepare(
      'UPDATE router_log SET outcome = ?, outcome_at = ?, reason = COALESCE(?, reason), chosen = COALESCE(chosen, ?), ' +
        'chosen_at = CASE WHEN chosen IS NULL AND ? IS NOT NULL THEN ? ELSE chosen_at END, ' +
        'chosen_task = COALESCE(chosen_task, ?) WHERE key = ? AND outcome IS NULL'
    )
    .run(
      outcome,
      input.at,
      input.reason ?? null,
      chosen,
      chosen,
      input.at,
      chosen ? taskOfTarget(core, chosen) : null,
      key
    )
  if (written.changes > 0) {
    outcomeChatEvent(core, {
      key,
      outcome,
      at: input.at,
      chosen,
      target: row.target,
      reason: input.reason ?? null
    })
    // Codex r2/r3: a matched paste is the owner's pick, as the backfill reads it — a reopened auto card too.
    if (outcome === 'paste' && chosen && row.chosen === null) {
      ownerChoiceChatEvent(core, { key, chosen, at: input.at })
    }
  }
  journalOutcome(core, key)
}

// R5a: a feed line on every outcome; the feed is a side note, so its failure never undoes the outcome.
function journalOutcome(core: PulseCore, key: string): void {
  try {
    journalRouterOutcome(core, key)
  } catch (error) {
    console.warn('[hq-router] feed line failed', key, error)
  }
}

const WEEK_MS = 7 * 24 * 60 * 60_000

/**
 * T0: the cards the router routed that closed without the owner's choice (the bell's `gone` when a poll
 * stopped reporting the mark, a settled auto-send, a skip) — read from the bell, so every way a card
 * ends leaves an outcome. A row whose card never appears and is older than a week is `gone`.
 */
export function reconcileRouterOutcomes(core: PulseCore, now: number): number {
  // Why: a row made before outcomes has its choice but no outcome.
  core.db
    .prepare(
      "UPDATE router_log SET outcome = CASE WHEN chosen = target THEN 'sent' ELSE 'other' END, " +
        'outcome_at = chosen_at WHERE outcome IS NULL AND chosen IS NOT NULL'
    )
    .run()
  const open = core.db
    .prepare('SELECT key, at, target FROM router_log WHERE outcome IS NULL AND at > ?')
    .all(now - 30 * 24 * 60 * 60_000) as { key: string; at: number; target: string }[]
  let settled = 0
  for (const row of open) {
    const rest = row.key.replace(/^slack:/, '')
    const item = core.db
      .prepare(
        'SELECT created_at, done_at, done_action FROM inbox WHERE dedupe_key IN (?, ?) OR dedupe_key LIKE ? ORDER BY created_at DESC LIMIT 1'
      )
      .get(
        `hq-intake:${rest}`,
        `router:${rest}`,
        `hq-intake:conv:%:${rest.slice(rest.lastIndexOf(':') + 1)}`
      ) as { created_at: number; done_at: number | null; done_action: string | null } | undefined
    if (!item) {
      if (now - row.at > WEEK_MS + 24 * 60 * 60_000) {
        logOutcome(core, row.key, { outcome: 'gone', at: now, reason: 'card-missing' })
        settled += 1
      }
      continue
    }
    if (item.done_at === null) {
      continue
    }
    const at = item.done_at
    if (item.done_action === 'gone') {
      const expired = at - item.created_at >= WEEK_MS - 60 * 60_000
      logOutcome(core, row.key, {
        outcome: 'gone',
        at,
        reason: expired ? 'expired-after-a-week' : 'mark-removed-or-message-gone'
      })
    } else if (item.done_action === 'router-sent' || item.done_action === 'sent') {
      // Why: «sent» with no choice logged is the settle of a thread sent by itself — `router-sent` since
      // Codex 03.12, plain `sent` before it.
      logOutcome(core, row.key, { outcome: 'auto', at, chosen: row.target })
    } else {
      logOutcome(core, row.key, { outcome: 'skipped', at, reason: item.done_action ?? 'closed' })
    }
    settled += 1
  }
  return settled
}

/** Per route class, what became of the cards routed since a moment. */
export function routerStats(core: PulseCore, since: number): RouterClassStats[] {
  const rows = core.db
    .prepare(
      'SELECT how, target, top, outcome, chosen, target_task, chosen_task FROM router_log WHERE at >= ?'
    )
    .all(since) as {
    how: string
    target: string
    top: string
    outcome: string | null
    chosen: string | null
    target_task: string | null
    chosen_task: string | null
  }[]
  const byHow = new Map<string, RouterClassStats>()
  for (const row of rows) {
    const stats =
      byHow.get(row.how) ??
      ({
        how: row.how,
        n: 0,
        chatRight: 0,
        workRight: 0,
        top3: 0,
        skipped: 0,
        gone: 0,
        open: 0,
        share: 0
      } satisfies RouterClassStats)
    byHow.set(row.how, stats)
    if (row.outcome === 'skipped') {
      stats.skipped += 1
    } else if (row.outcome === 'gone') {
      stats.gone += 1
    } else if (!row.outcome) {
      stats.open += 1
    } else if (!row.chosen) {
      // Why: closed «sent» with no chat to compare — nothing to be right or wrong about.
      stats.skipped += 1
    } else {
      stats.n += 1
      const chat = row.chosen === row.target
      stats.chatRight += chat ? 1 : 0
      stats.workRight += chat || (!!row.target_task && row.target_task === row.chosen_task) ? 1 : 0
      let top: unknown = []
      try {
        top = JSON.parse(row.top)
      } catch {
        top = []
      }
      stats.top3 += Array.isArray(top) && top.includes(row.chosen) ? 1 : 0
    }
  }
  const total = [...byHow.values()].reduce((sum, entry) => sum + entry.n, 0)
  return [...byHow.values()]
    .map((entry) => ({ ...entry, share: total > 0 ? entry.n / total : 0 }))
    .sort((a, b) => b.n - a.n || a.how.localeCompare(b.how))
}

/**
 * Router v2 T4: per auto class, the cards decided since a moment — the owner sent, pasted or picked
 * another chat, or the class sent it by itself — and how many went to the offered chat. A card sent by
 * itself counts as right: nothing marks it wrong until T5's «Не туда», and without it a class that went
 * auto would drop out once the owner's own decisions left the window.
 */
export function routerAutoRecords(
  core: PulseCore,
  since: number
): Map<string, { n: number; right: number }> {
  const rows = core.db
    .prepare(
      'SELECT auto_class, COUNT(*) AS n, SUM(CASE WHEN chosen = target THEN 1 ELSE 0 END) AS right ' +
        "FROM router_log WHERE at >= ? AND auto_class IS NOT NULL AND chosen IS NOT NULL AND outcome IN ('sent', 'other', 'paste', 'auto') " +
        'GROUP BY auto_class'
    )
    .all(since) as { auto_class: string; n: number; right: number | null }[]
  return new Map(rows.map((row) => [row.auto_class, { n: row.n, right: row.right ?? 0 }]))
}

/**
 * Router v2 T5: where a card the router sent by itself really belongs. `by: 'router'` — its own send
 * (send first, the runner-up after «не моё»): «sent-first» on the offered chat, which the T4 gate does
 * not count. `by: 'owner'` — his «OK» or «Wrong chat»: «sent» on the offered chat, which it does. Any
 * other chat is «other» — so a runner-up after «не моё» counts against the class on purpose: the first
 * chat said the pick was wrong. Unlike logOutcome it rewrites an outcome already written, on an auto row only.
 */
export function rewriteAutoOutcome(
  core: PulseCore,
  key: string,
  input: { chosen: string; at: number; reason: string; by: 'router' | 'owner' }
): void {
  const written = core.db
    .prepare(
      "UPDATE router_log SET outcome = CASE WHEN target = ? THEN ? ELSE 'other' END, outcome_at = ?, " +
        'reason = ?, chosen = ?, chosen_at = ?, chosen_task = ? WHERE key = ? AND auto = 1 ' +
        "AND COALESCE(outcome, '') != 'cancelled' " +
        // Why (ship review 02.12): the router's own write never replaces the owner's «OK» or «Wrong chat».
        "AND (? = 'owner' OR COALESCE(reason, '') NOT IN ('ok', 'wrong-chat')) " +
        // Codex 08.12: a retry (same chat, reason, outcome) is no new fact — no rewrite, so no new events.
        "AND NOT (chosen IS ? AND reason IS ? AND outcome IS (CASE WHEN target = ? THEN ? ELSE 'other' END))"
    )
    .run(
      input.chosen,
      input.by === 'owner' ? 'sent' : 'sent-first',
      input.at,
      input.reason,
      input.chosen,
      input.at,
      taskOfTarget(core, input.chosen),
      key,
      input.by,
      input.chosen,
      input.reason,
      input.chosen,
      input.by === 'owner' ? 'sent' : 'sent-first'
    )
  if (written.changes > 0) {
    rewriteChatEvents(core, key, input)
  }
  journalOutcome(core, key)
}

/**
 * X1: the owner cancelled a message the router sent by itself («Cancel» on its card). Neither «sent»
 * nor «other»: it says nothing about whether the chat was right, so the chat is cleared and the row
 * stays out of the T4 gate (routerAutoRecords counts only sent / other / paste / auto) and out of the
 * per-class right/wrong counts (a closed row with no chat counts as skipped).
 */
export function cancelAutoOutcome(core: PulseCore, key: string, at: number): void {
  // Router v4 T2: the chat it went to and the offered one, read before the chat is cleared.
  const before = core.db.prepare('SELECT chosen, target FROM router_log WHERE key = ?').get(key) as
    | { chosen: string | null; target: string }
    | undefined
  // Codex 08.12: a second Cancel is a retry — it changes no row, so it adds no second outcome event.
  const done = core.db
    .prepare(
      "UPDATE router_log SET outcome = 'cancelled', outcome_at = ?, reason = 'cancelled', chosen = NULL, " +
        "chosen_at = NULL, chosen_task = NULL WHERE key = ? AND auto = 1 AND outcome IS NOT 'cancelled'"
    )
    .run(at, key)
  if (done.changes === 0) {
    console.warn('[hq-router] cancel: no auto row to mark in the log', key)
    return
  }
  outcomeChatEvent(core, {
    key,
    outcome: 'cancelled',
    at,
    chosen: before?.chosen ?? null,
    target: before?.target ?? null,
    reason: 'cancelled'
  })
  journalOutcome(core, key)
}

/** Router v2 T5: the chat the router itself last sent this card to, from the log — so a poll that sent
 *  but never saved the card (a crash, a failed sync) does not send it again. */
export function autoSentTo(core: PulseCore, key: string): { chat: string; at: number } | null {
  const row = core.db
    .prepare(
      "SELECT chosen, chosen_at FROM router_log WHERE key = ? AND auto = 1 AND reason IN ('send-first', 'not-mine') " +
        'AND chosen IS NOT NULL'
    )
    .get(key) as { chosen: string; chosen_at: number | null } | undefined
  return row ? { chat: row.chosen, at: row.chosen_at ?? 0 } : null
}

/** Codex 04.12: the router log settled this card `auto` — the router closed it, not the owner's Send. */
export function routerAutoSettled(core: PulseCore, key: string): boolean {
  return (
    core.db.prepare("SELECT 1 FROM router_log WHERE key = ? AND outcome = 'auto'").get(key) !==
    undefined
  )
}

/** Router not-mine loop (02.12): the owner already closed this message the router sent by itself — «OK»,
 *  «Wrong chat» or «Cancel» — so the router sends it nowhere else. */
export function ownerClosedAuto(core: PulseCore, key: string): boolean {
  const row = core.db
    .prepare(
      "SELECT 1 FROM router_log WHERE key = ? AND auto = 1 AND (outcome = 'cancelled' " +
        "OR reason IN ('ok', 'wrong-chat'))"
    )
    .get(key)
  return row !== undefined
}

/**
 * Router v2 T5: a send-first card back with the owner after two «не моё» (or no chat left to try) — the
 * row is open again, so his «Send» writes the outcome; the reason stays until then.
 */
export function reopenAutoOutcome(core: PulseCore, key: string, reason: string): void {
  core.db
    .prepare(
      'UPDATE router_log SET outcome = NULL, outcome_at = NULL, chosen = NULL, chosen_at = NULL, ' +
        'chosen_task = NULL, reason = ? WHERE key = ? AND auto = 1 ' +
        // Why (ship review 02.12): a card the owner closed meanwhile keeps his outcome.
        "AND COALESCE(outcome, '') != 'cancelled' AND COALESCE(reason, '') NOT IN ('ok', 'wrong-chat')"
    )
    .run(reason, key)
}

/** Router v2 T5: the send-first did not go (the chat could not take it) — the card waits as before. */
// Router v3 T4: `auto = true` is the reverse — a no-chat start the router made by itself, so its outcome is written.
export function unmarkAutoRoute(core: PulseCore, key: string, auto = false): void {
  core.db
    .prepare('UPDATE router_log SET auto = ? WHERE key = ? AND outcome IS NULL')
    .run(auto ? 1 : 0, key)
}

/** Where the card went in the end: the owner's pick, or (`router`) the chat a 🆕 started by itself — the
 *  owner asked for a new chat, so it is no choice of his against the router's (Codex r2). */
export function logChoice(
  core: PulseCore,
  key: string,
  chosen: string,
  at: number,
  by: 'owner' | 'router' = 'owner'
): void {
  const chose = core.db
    .prepare('UPDATE router_log SET chosen = ?, chosen_at = ? WHERE key = ? AND chosen IS NULL')
    .run(chosen, at, key)
  if (chose.changes > 0 && by === 'owner') {
    ownerChoiceChatEvent(core, { key, chosen, at })
  }
  // T0: «sent» when it went where the router offered, «other» when the owner picked another chat.
  logOutcome(core, key, { outcome: 'sent', chosen, at })
}
