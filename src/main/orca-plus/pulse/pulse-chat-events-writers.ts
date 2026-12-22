// Router v4 T2: what each pulse writer adds to the chat event log, kept here so the writers stay one call.
// Every event is written only for a fact the writer really stored (its own guard passed).
import type { HqJournalEntry } from '../../../shared/hq-journal'
import { HQ_JOURNAL_KIND } from '../../../shared/hq-journal'
import { appendChatEvent, appendMarkEvent } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'
import { routeFixChatEvent } from './pulse-router-fix'

/** A journal row that is a chat fact: a confirmed handoff, or the chat's close at its real time. A seeded
 *  chat's open (Codex r2) is a handoff too: openHqChat writes it only once the successor took the work. */
export function journalChatEvent(core: PulseCore, entry: HqJournalEntry): void {
  if (!entry.sessionId) {
    return
  }
  const seeded = entry.kind === HQ_JOURNAL_KIND.sessionOpen && entry.refKind === 'session'
  if ((entry.kind === HQ_JOURNAL_KIND.sessionHandoff || seeded) && entry.refId) {
    appendChatEvent(core, {
      kind: 'handoff',
      at: entry.at,
      sessionId: entry.sessionId,
      otherSessionId: entry.refId,
      dedupe: `handoff:${entry.sessionId}:${entry.refId}`
    })
  } else if (
    entry.kind === HQ_JOURNAL_KIND.sessionPlan &&
    entry.refId &&
    entry.dedupeKey?.startsWith(`${HQ_JOURNAL_KIND.sessionPlan}:lead-handover:`)
  ) {
    planLeadHandoverEvent(core, entry.sessionId, entry.address, entry.refId, entry.at)
  } else if (entry.kind === HQ_JOURNAL_KIND.sessionClose) {
    appendChatEvent(core, {
      kind: 'close',
      at: entry.at,
      sessionId: entry.sessionId,
      ref: entry.id,
      dedupe: `close:${entry.id}`
    })
  }
}

/** Codex 08.12: a plan's Lead handover on the Lead's own thread moves no chats (no reassign), so only its
 *  journal row tells it. A reassign that already logged a handover to this chat makes it no new event. */
function planLeadHandoverEvent(
  core: PulseCore,
  from: string,
  fromAddress: string | null,
  to: string,
  at: number
): void {
  // Why both Leads (Codex r1): B took over C's team earlier — that is no record of A handing over to B.
  // Why the event log (Codex r2): lead_handovers is current state — a later hand-back drops the row.
  let logged: unknown
  try {
    logged = core.db
      .prepare(
        "SELECT 1 FROM chat_events WHERE kind = 'lead_handover' AND session_id = ? " +
          "AND json_extract(detail, '$.fromLead') IN (?, ?) LIMIT 1"
      )
      .get(to, from, fromAddress ?? from)
  } catch {
    // Codex r3: no log table (its create failed) must not roll back the journal row this rides on.
    return
  }
  if (logged) {
    return
  }
  appendChatEvent(core, {
    kind: 'lead_handover',
    at,
    sessionId: to,
    otherSessionId: from,
    detail: { fromSession: from, planOnly: true },
    dedupe: `lead_handover:plan:${from}:${to}`
  })
}

/** A chat that gave back the address it was given before its first turn: closed then. */
export function releaseChatEvent(
  core: PulseCore,
  sessionId: string,
  address: string,
  at: number
): void {
  appendChatEvent(core, {
    kind: 'close',
    at,
    sessionId,
    detail: { released: address },
    dedupe: `close:release:${sessionId}:${at}`
  })
}

/** A route the router made; `mark` names the owner's reaction it answers (👾 or 🆕), none for a paste.
 *  `written` (Codex r2): router_log kept the route — a write it ignored (a closed card) is no route, while
 *  the reaction was still seen. One event per distinct route: a replacement that changes only the send or
 *  the runners-up is a new one. */
export function routeChatEvents(
  core: PulseCore,
  entry: {
    key: string
    at: number
    how: string
    target: string
    top: readonly string[]
    auto: boolean
    autoClass?: string | null
    mark?: 'intake' | 'new' | null
    threadTs?: string | null
  },
  written: boolean
): void {
  if (entry.mark) {
    appendMarkEvent(core, entry.key, entry.at, { mark: entry.mark }, entry.threadTs)
  }
  if (!written) {
    return
  }
  appendChatEvent(core, {
    kind: 'route',
    at: entry.at,
    sessionId: entry.target === 'new' ? null : entry.target,
    ref: entry.key,
    detail: {
      how: entry.how,
      target: entry.target,
      top: entry.top,
      auto: entry.auto,
      autoClass: entry.autoClass ?? null
    },
    threadTs: entry.threadTs ?? null,
    dedupe: routeDedupe(entry)
  })
}

/** The backfill builds the same key from router_log's columns (`top` is the JSON it stored). */
function routeDedupe(entry: {
  key: string
  how: string
  target: string
  top: readonly string[]
  auto: boolean
  autoClass?: string | null
}): string {
  const auto = entry.auto ? 1 : 0
  return `route:${entry.key}:${entry.how}:${entry.target}:${auto}:${entry.autoClass ?? ''}:${JSON.stringify(entry.top)}`
}

/** How a card ended, beside the chat the router offered. */
export function outcomeChatEvent(
  core: PulseCore,
  input: {
    key: string
    outcome: string
    at: number
    chosen: string | null
    target: string | null
    reason: string | null
  }
): void {
  appendChatEvent(core, {
    kind: 'outcome',
    at: input.at,
    sessionId: input.chosen,
    otherSessionId: input.target && input.target !== 'new' ? input.target : null,
    ref: input.key,
    detail: { outcome: input.outcome, reason: input.reason },
    dedupe: `outcome:${input.key}:${input.outcome}:${input.at}`
  })
}

/** The owner's pick for a card; `fix` when it is not the chat the router offered. */
export function ownerChoiceChatEvent(
  core: PulseCore,
  input: { key: string; chosen: string; at: number; reason?: string }
): void {
  const row = core.db.prepare('SELECT target FROM router_log WHERE key = ?').get(input.key)
  const target = row ? String(row.target) : null
  appendChatEvent(core, {
    kind: 'owner_choice',
    at: input.at,
    sessionId: input.chosen,
    otherSessionId: target && target !== 'new' ? target : null,
    ref: input.key,
    detail: {
      fix: target === null ? null : input.chosen !== target,
      ...(input.reason ? { reason: input.reason } : {})
    },
    dedupe: `owner_choice:${input.key}:${input.chosen}:${input.at}`
  })
  // Router v4 T5: a pick other than the chat that had the card is also a lesson for the replay.
  if (target !== null) {
    routeFixChatEvent(core, {
      key: input.key,
      offered: target,
      chosen: input.chosen,
      at: input.at,
      reason: input.reason ?? null
    })
  }
}

/** A Lead move as `moveChatLead` stored it, and the whole team's handover when it was one. */
export function leadMoveChatEvents(
  core: PulseCore,
  input: {
    chat: string
    sessionId: string
    fromLead: string
    toLead: string
    toSessionId: string
    at: number
    handover: boolean
  }
): void {
  const { chat, fromLead, toLead, at } = input
  appendChatEvent(core, {
    kind: 'lead_move',
    at,
    sessionId: input.sessionId,
    otherSessionId: input.toSessionId,
    detail: { chat, fromLead, toLead, whole: input.handover },
    dedupe: `lead_move:${chat}:${fromLead}:${toLead}:${at}`
  })
  if (input.handover) {
    leadHandoverChatEvent(core, input)
  }
}

export function leadHandoverChatEvent(
  core: PulseCore,
  input: { fromLead: string; toLead: string; toSessionId: string; at: number }
): void {
  const { fromLead, toLead, at } = input
  appendChatEvent(core, {
    kind: 'lead_handover',
    at,
    sessionId: input.toSessionId,
    detail: { fromLead, toLead },
    dedupe: `lead_handover:${fromLead}:${toLead}:${at}`
  })
}

/** An auto row's outcome rewritten (the owner's OK / Wrong chat, or the router's runner-up): the outcome as
 *  router_log now has it, and the owner's pick when it was his. */
export function rewriteChatEvents(
  core: PulseCore,
  key: string,
  input: { chosen: string; at: number; reason: string; by: 'router' | 'owner' }
): void {
  const row = core.db.prepare('SELECT target, outcome FROM router_log WHERE key = ?').get(key)
  const { chosen, at, reason } = input
  outcomeChatEvent(core, {
    key,
    outcome: String(row?.outcome ?? ''),
    at,
    chosen,
    target: String(row?.target ?? ''),
    reason
  })
  if (input.by === 'owner') {
    ownerChoiceChatEvent(core, { key, chosen, at, reason })
  }
}
