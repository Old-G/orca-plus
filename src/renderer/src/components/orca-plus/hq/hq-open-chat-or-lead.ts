// Custom build (hq-to-chat-revive, T9 02.12): «To chat» and every other jump from HQ into a chat never
// ends in «the chat is closed». The chat is brought back from its record and shown; when it cannot be,
// its Lead opens instead (the chat that started it, then the Lead of its plan), then the Shtab. The
// card's words wait in that chat's input line as a draft — never sent.
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'

export type HqChatTarget = { worktreeId: string | null; sessionId: string }

export type HqOpenOutcome =
  | { kind: 'chat' }
  | { kind: 'lead'; chat: HqChatTarget }
  | { kind: 'shtab'; chat: HqChatTarget }
  | { kind: 'none' }
  | { kind: 'cancelled' }

export type HqOpenDeps = {
  /** Shows the chat (open already, or brought back from its record); true when it is on screen. */
  open: (chat: HqChatTarget) => Promise<boolean>
  /** Chats that stand above `sessionId`, nearest first: who started it, then its plan's Lead. */
  leadsOf: (sessionId: string) => Promise<HqChatTarget[]>
  /** The Lead named by the Shtab's plan. */
  shtab: () => Promise<HqChatTarget | null>
  /** Puts `text` into the chat's input line without sending it. */
  putDraft: (chat: HqChatTarget, text: string) => void
  /** False once the owner has asked for another chat: a late fallback then shows nothing. */
  current?: () => boolean
}

/** The draft for an Approve card; null for any other card or line. */
export function hqApproveCardDraft(item: {
  kind: string
  type?: string
  title?: string
  body?: string | null
  inbox?: { refId?: string | null } | null
}): string | null {
  return item.kind === 'card' && item.type === 'approve'
    ? hqApproveChatDraft({
        ref: item.inbox?.refId ?? null,
        title: item.title ?? '',
        body: item.body ?? null
      })
    : null
}

/** The draft «По карточке Approve <ref>: …» a card's words become in the Lead's input line. */
export function hqApproveChatDraft(card: {
  ref: string | null
  title: string
  body: string | null
}): string {
  const ref = card.ref ? ` ${card.ref}` : ''
  const body = (card.body ?? '').trim()
  const lines = [`По карточке Approve${ref}: ${card.title.trim()}`]
  if (body) {
    lines.push(body.length > 1_200 ? `${body.slice(0, 1_200)}…` : body)
  }
  return lines.join('\n')
}

/**
 * Opens `chat`; if it cannot come back, the nearest Lead that can, then the Shtab. `draft` goes into the
 * input of the Lead or Shtab only — an alive chat is just opened.
 */
export async function openHqChatOrLead(
  chat: HqChatTarget,
  draft: string | null,
  deps: HqOpenDeps
): Promise<HqOpenOutcome> {
  if (await deps.open(chat).catch(() => false)) {
    return { kind: 'chat' }
  }
  const tried = new Set([chat.sessionId])
  const leads = await deps.leadsOf(chat.sessionId).catch(() => [])
  for (const lead of leads) {
    if (deps.current?.() === false) {
      return { kind: 'cancelled' }
    }
    if (tried.has(lead.sessionId)) {
      continue
    }
    tried.add(lead.sessionId)
    if (await deps.open(lead).catch(() => false)) {
      // Why (Codex 02.12): the owner may have picked another chat while this one opened.
      if (deps.current?.() === false) {
        return { kind: 'cancelled' }
      }
      if (draft) {
        deps.putDraft(lead, draft)
      }
      return { kind: 'lead', chat: lead }
    }
  }
  const shtab = await deps.shtab().catch(() => null)
  if (deps.current?.() === false) {
    return { kind: 'cancelled' }
  }
  if (shtab && !tried.has(shtab.sessionId) && (await deps.open(shtab).catch(() => false))) {
    if (deps.current?.() === false) {
      return { kind: 'cancelled' }
    }
    if (draft) {
      deps.putDraft(shtab, draft)
    }
    return { kind: 'shtab', chat: shtab }
  }
  return { kind: 'none' }
}

/**
 * The chats above `sessionId` through the recorded launches, nearest first. A handoff is the same chat
 * going on: its earlier sessions lend their launcher but are never offered as a Lead themselves.
 */
export function hqParentChain(links: HqChatLinksResult, sessionId: string): string[] {
  const parentOf = new Map(links.links.map((link) => [link.sessionId, link.parentSessionId]))
  const before = new Map(links.continues.map((step) => [step.sessionId, step.fromSessionId]))
  const chain: string[] = []
  const seen = new Set([sessionId])
  let at: string | undefined = sessionId
  while (at) {
    const parent = parentOf.get(at)
    const next: string | undefined = parent ?? before.get(at)
    if (!next || seen.has(next)) {
      break
    }
    seen.add(next)
    if (parent) {
      chain.push(parent)
    }
    at = next
  }
  return chain
}
