// Router v4 T2: what each pulse writer adds to the chat event log, kept here so the writers stay one call.
// Every event is written only for a fact the writer really stored (its own guard passed).
import type { HqJournalEntry } from '../../../shared/hq-journal'
import { HQ_JOURNAL_KIND } from '../../../shared/hq-journal'
import { appendChatEvent, slackPlaceOfKey } from './pulse-chat-events'
import type { PulseCore } from './pulse-core'

/** A journal row that is a chat fact: a confirmed handoff, or the chat's close at its real time. */
export function journalChatEvent(core: PulseCore, entry: HqJournalEntry): void {
  if (!entry.sessionId) {
    return
  }
  if (entry.kind === HQ_JOURNAL_KIND.sessionHandoff && entry.refId) {
    appendChatEvent(core, {
      kind: 'handoff',
      at: entry.at,
      sessionId: entry.sessionId,
      otherSessionId: entry.refId,
      dedupe: `handoff:${entry.sessionId}:${entry.refId}`
    })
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

/** A route the router made; `mark` names the owner's reaction it answers (👾 or 🆕), none for a paste. */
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
  }
): void {
  const place = slackPlaceOfKey(entry.key)
  if (entry.mark && place?.ts) {
    appendChatEvent(core, {
      kind: 'mark',
      at: entry.at,
      channel: place.channel,
      ts: place.ts,
      ref: entry.key,
      detail: { mark: entry.mark },
      dedupe: `mark:${place.channel}:${place.ts}`
    })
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
    dedupe: `route:${entry.key}:${entry.how}:${entry.target}`
  })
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
    appendChatEvent(core, {
      kind: 'lead_handover',
      at,
      sessionId: input.toSessionId,
      detail: { fromLead, toLead },
      dedupe: `lead_handover:${fromLead}:${toLead}:${at}`
    })
  }
}
