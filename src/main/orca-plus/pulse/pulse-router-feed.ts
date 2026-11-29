// Custom build (router feedback R5a, owner 29.11 «роутер b»): every way a routed card ends leaves a line
// in the HQ+ feed — «ушло: <чат> · <карточка>» or «не ушло (<причина>): <карточка>» — so the owner sees
// what 👾 did without opening the router log. Written from router_log after its outcome is set.
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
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
  const rest = key.replace(/^slack:/, '')
  const row = core.db
    .prepare(
      'SELECT title FROM inbox WHERE dedupe_key IN (?, ?) OR dedupe_key LIKE ? ORDER BY created_at DESC LIMIT 1'
    )
    .get(
      `hq-intake:${rest}`,
      `router:${rest}`,
      `hq-intake:conv:%:${rest.slice(rest.lastIndexOf(':') + 1)}`
    ) as { title: string | null } | undefined
  return row?.title?.trim() || null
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
