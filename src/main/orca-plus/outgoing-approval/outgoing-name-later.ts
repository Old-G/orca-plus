// Custom build (approve-slack-names): a Slack card raised before Slack named its place — the card waits
// 3 s at most — is named again with a longer wait, and its body is rewritten in place, so the owner reads
// `DM: Name` instead of a bare id while the card is still open.
import {
  outgoingApprovalBellItem,
  splitOutgoingApprovalBody,
  type OutgoingApprovalContext
} from '../../../shared/outgoing-approval/outgoing-approval-bell'
import type { PulseDraft, PulseInboxItem } from '../../../shared/pulse-types'
import { slackConversationName } from './outgoing-slack-names'

/** The second, background try at a card's Slack names waits this long for Slack. */
export const NAME_LATER_SLACK_MS = 15_000

/** Slack's name for an id, else the ledger's name for a member or DM partner (`DM with Name`). */
export function slackOrLedgerName(
  peerName: (id: string) => string | null,
  timeoutMs?: number
): (id: string) => Promise<string | null> {
  return async (id) => {
    const bySlack = await slackConversationName(id, timeoutMs)
    if (bySlack) {
      return bySlack
    }
    const person = peerName(id)
    return person ? `DM with ${person}` : null
  }
}

export type NameLaterDeps = {
  /** Names the draft with the slow lookups (Slack's longer wait, then the ledger). */
  describe: (draft: PulseDraft) => Promise<OutgoingApprovalContext>
  openCard: (draftId: string) => PulseInboxItem | null
  setBody: (cardId: string, body: string) => void
  keep: (draftId: string, context: OutgoingApprovalContext) => void
}

/** A Slack card whose context has no name, or whose stored card still shows an unknown place — a
 *  context named after the card was raised (its options asked) leaves the card itself unnamed. */
export function needsNameLater(
  draft: PulseDraft,
  context: OutgoingApprovalContext | undefined,
  cardBody: string | null = null
): boolean {
  const slack = Boolean(draft.call && /slack/i.test(draft.call.service) && draft.target)
  return slack && (!context?.targetName || (cardBody !== null && hasUnknownPlace(cardBody)))
}

function hasUnknownPlace(body: string | null): boolean {
  const { place } = splitOutgoingApprovalBody(body)
  return place === null || place.includes('Unknown place:')
}

/** Once per draft; true when the card got a name. */
export function createNameLater(deps: NameLaterDeps): (draft: PulseDraft) => Promise<boolean> {
  const tried = new Set<string>()
  return async (draft) => {
    if (tried.has(draft.id)) {
      return false
    }
    tried.add(draft.id)
    const context = await deps.describe(draft).catch(() => null)
    if (!context?.targetName) {
      return false
    }
    deps.keep(draft.id, context)
    const card = deps.openCard(draft.id)
    const body = outgoingApprovalBellItem(draft, context).body
    // Why: only a card whose place is unknown is rewritten — a named one keeps what it showed (a card
    // restored before the chat records opened would lose its sender).
    if (card && body && hasUnknownPlace(card.body)) {
      deps.setBody(card.id, body)
    }
    return true
  }
}

export type UnnamedSweepDeps = {
  describe: (
    draft: PulseDraft,
    slackName: (id: string) => Promise<string | null>
  ) => Promise<OutgoingApprovalContext>
  /** The slow Slack lookup, with the ledger behind it. */
  slackName: (id: string) => Promise<string | null>
  pending: () => readonly PulseDraft[]
  known: (draftId: string) => OutgoingApprovalContext | undefined
  keep: (draftId: string, context: OutgoingApprovalContext) => void
  openCards: () => readonly PulseInboxItem[]
  setBody: (cardId: string, body: string) => void
}

/** Runs after each bell sync: every held Slack card still without a name gets its one slow try. */
export function createUnnamedSweep(deps: UnnamedSweepDeps): () => void {
  const nameLater = createNameLater({
    describe: (draft) => deps.describe(draft, deps.slackName),
    openCard: (draftId) => deps.openCards().find((item) => item.refId === draftId) ?? null,
    setBody: deps.setBody,
    keep: deps.keep
  })
  return () => {
    try {
      const cards = deps.openCards()
      for (const draft of deps.pending()) {
        const card = cards.find((item) => item.refId === draft.id)
        if (needsNameLater(draft, deps.known(draft.id), card?.body ?? null)) {
          void nameLater(draft).catch((error: unknown) =>
            console.warn('[outgoing-approval] naming later failed:', error)
          )
        }
      }
    } catch (error) {
      // Why: naming is best effort; it never stops the bell or the app's start.
      console.warn('[outgoing-approval] naming sweep failed:', error)
    }
  }
}
