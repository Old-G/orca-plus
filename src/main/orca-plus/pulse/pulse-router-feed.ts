// Custom build (router feedback R5a, owner 29.11 «роутер b»): every way a routed card ends leaves a line
// in the HQ+ feed — «ушло: <чат> · <карточка>» or «не ушло (<причина>): <карточка>» — so the owner sees
// what 👾 did without opening the router log. Written from router_log after its outcome is set.
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  HQ_JOURNAL_TITLE_MAX
} from '../../../shared/hq-journal'
import type { PulseCore } from './pulse-core'
import { recordJournal } from './pulse-journal'

const HOUR_MS = 60 * 60_000
const WENT = new Set(['sent', 'other', 'paste', 'auto', 'sent-first'])

const REASON_RU: Record<string, string> = {
  'card-missing': 'карточки нет',
  'expired-after-a-week': 'неделя прошла',
  'mark-removed-or-message-gone': 'метку сняли или сообщение удалено',
  cancelled: 'отменено',
  skipped: 'пропущено',
  dismissed: 'пропущено'
}

type OutcomeRow = {
  key: string
  outcome: string | null
  outcome_at: number | null
  chosen: string | null
  reason: string | null
}

/** The card's line as the owner saw it in To work («Ann: …»), found the way reconcile finds the card. */
export function routerCardTitle(core: PulseCore, key: string): string | null {
  const row = routerCard<{ title: string | null }>(core, key, 'title')
  return row?.title?.trim() || null
}

/**
 * The newest inbox card for a routed key. Why the range: a bare `LIKE` makes SQLite scan the whole inbox
 * (seconds on the main thread); bounded to the `hq-intake:conv:` prefix it stays on inbox_by_dedupe.
 */
export function routerCard<T>(core: PulseCore, key: string, columns: string): T | undefined {
  const rest = key.replace(/^slack:/, '')
  return core.db
    .prepare(
      `SELECT ${columns} FROM inbox WHERE dedupe_key IN (?, ?) OR (dedupe_key >= 'hq-intake:conv:' ` +
        "AND dedupe_key < 'hq-intake:conv;' AND dedupe_key LIKE ?) ORDER BY created_at DESC LIMIT 1"
    )
    .get(
      `hq-intake:${rest}`,
      `router:${rest}`,
      `hq-intake:conv:%:${rest.slice(rest.lastIndexOf(':') + 1)}`
    ) as T | undefined
}

/** A chat's name for the line: its address, or a short id when it has none yet. */
export function routerChatName(core: PulseCore, sessionId: string): string {
  if (sessionId === 'new') {
    return 'новый чат'
  }
  const row = core.db
    .prepare('SELECT address FROM sessions WHERE session_id = ?')
    .get(sessionId) as { address: string | null } | undefined
  return row?.address || sessionId.slice(0, 8)
}

function projectOf(core: PulseCore, sessionId: string | null): string | null {
  if (!sessionId) {
    return null
  }
  const row = core.db
    .prepare('SELECT project FROM sessions WHERE session_id = ?')
    .get(sessionId) as { project: string | null } | undefined
  return row?.project ?? null
}

function clip(text: string): string {
  return text.length > HQ_JOURNAL_TITLE_MAX ? `${text.slice(0, HQ_JOURNAL_TITLE_MAX - 1)}…` : text
}

/**
 * The feed line for a router_log row's current outcome. One line per outcome and chat (the dedupe key
 * carries both), and a newer outcome of the same card settles the older line. An outcome older than an
 * hour — the back-fill of rows made before outcomes — writes nothing, so a restart does not flood the feed.
 */
export function journalRouterOutcome(core: PulseCore, key: string): boolean {
  const row = core.db
    .prepare('SELECT key, outcome, outcome_at, chosen, reason FROM router_log WHERE key = ?')
    .get(key) as OutcomeRow | undefined
  if (!row?.outcome || row.outcome_at === null) {
    return false
  }
  if (core.clock.now() - row.outcome_at > HOUR_MS) {
    return false
  }
  const card = routerCardTitle(core, key) ?? key.replace(/^slack:/, '')
  const went = WENT.has(row.outcome) && !!row.chosen
  const title = went
    ? `ушло: ${routerChatName(core, row.chosen!)} · ${card}`
    : `не ушло (${REASON_RU[row.reason ?? row.outcome] ?? row.reason ?? row.outcome}): ${card}`
  const sessionId = went && row.chosen !== 'new' ? row.chosen : null
  recordJournal(core, [
    {
      at: row.outcome_at,
      workspace: HQ_JOURNAL_ALL_ROOMS,
      kind: HQ_JOURNAL_KIND.routerOutcome,
      project: projectOf(core, sessionId),
      address: null,
      sessionId,
      personId: null,
      title: clip(title),
      needs: 'nobody',
      status: 'done',
      replyTo: null,
      refKind: 'router',
      refId: key,
      source: 'hq-router',
      dedupeKey: `router-outcome:${key}:${row.outcome}:${row.chosen ?? '-'}`,
      supersedes: true
    }
  ])
  return true
}

/** Where a routed card's Slack message is: its channel and ts from the key, the thread from the card. */
export function routerSlackPlace(
  core: PulseCore,
  key: string
): { channel: string; ts: string; threadTs: string | null } | null {
  const match = /^slack:(?:conv:[^:]+:)?([A-Z0-9]+):(\d+\.\d+)$/.exec(key)
  if (!match?.[1] || !match[2]) {
    return null
  }
  const [, channel, ts] = match
  const rest = `${channel}:${ts}`
  const row = core.db
    .prepare(
      'SELECT body FROM inbox WHERE dedupe_key IN (?, ?) AND body IS NOT NULL ORDER BY created_at DESC LIMIT 1'
    )
    .get(`hq-intake:${rest}`, `router:${rest}`) as { body: string } | undefined
  let threadTs: string | null = null
  try {
    const value: unknown = row ? Reflect.get(Object(JSON.parse(row.body)), 'threadTs') : null
    threadTs = typeof value === 'string' && value ? value : null
  } catch {
    threadTs = null
  }
  return { channel, ts, threadTs }
}

export type RouterClosedCard = {
  key: string
  chat: string
  closedAt: number
  card: string
  chatName: string
  project: string | null
  /** The title of the chat's last DONE report, the «what was done» of the thanks. */
  report: string | null
  /** R5c: the chat's last report asks or is stuck (BLOCKED / NEEDS DECISION) — the task is not done. */
  unfinished: boolean
}

// Why: a report is a card for the owner while it needs him; a closed chat that left one did not finish.
// The optional head is the chat's name a turn summary starts with («acme/w1: DONE …»).
const HEAD = String.raw`^(?:.{0,120}?:\s*)?`
const UNFINISHED_MARK = new RegExp(`${HEAD}(?:BLOCKED|NEEDS[ -]DECISION)\\b`, 'i')
const DONE_MARK = new RegExp(`${HEAD}(?:DONE|ГОТОВО)(?=$|[\\s:·—-])`, 'i')
const REPORTS_READ = 20

type ReportRow = { title: string; needs: string; status: string; source: string }

/** R5c: the chat is stuck or asks — an open card for the owner, or a BLOCKED / NEEDS DECISION mark. */
export function routerReportUnfinished(row: ReportRow): boolean {
  return row.status !== 'done' || row.needs !== 'nobody' || UNFINISHED_MARK.test(row.title)
}

/** R5c: a DONE report — the chat's own `orca hq report`, or a line marked DONE; a plain turn summary
 *  (the chat's last words, whatever they were) is not one. */
export function routerReportDone(row: ReportRow): boolean {
  return (
    !routerReportUnfinished(row) &&
    (row.source === HQ_JOURNAL_REPORT_SOURCE || DONE_MARK.test(row.title))
  )
}

export function routerClosedCards(core: PulseCore, since: number): RouterClosedCard[] {
  const rows = core.db
    .prepare(
      'SELECT r.key, r.chosen, s.closed_at, s.address, s.project FROM router_log r JOIN sessions s ' +
        "ON s.session_id = r.chosen WHERE r.outcome IN ('sent', 'other', 'paste', 'auto', 'sent-first') " +
        'AND s.closed_at IS NOT NULL AND s.closed_at >= ? AND r.chosen_at <= s.closed_at'
    )
    .all(since) as {
    key: string
    chosen: string
    closed_at: number
    address: string | null
    project: string | null
  }[]
  return rows.map((row) => {
    const reports = core.db
      .prepare(
        'SELECT title, needs, status, source FROM journal WHERE kind = ? AND session_id = ? ORDER BY at DESC LIMIT ?'
      )
      .all(HQ_JOURNAL_KIND.chatReport, row.chosen, REPORTS_READ) as ReportRow[]
    const last = reports[0]
    return {
      key: row.key,
      chat: row.chosen,
      closedAt: row.closed_at,
      card: routerCardTitle(core, row.key) ?? row.key.replace(/^slack:/, ''),
      chatName: row.address || row.chosen.slice(0, 8),
      project: row.project,
      report: reports.find(routerReportDone)?.title ?? null,
      unfinished: !!last && routerReportUnfinished(last)
    }
  })
}
