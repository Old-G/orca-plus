// Custom build (hq-router T4, owner 26.11): what «👾 Router» lists — every open Router card (a 👾 mark,
// a pasted link or text), newest first. A mention or a ledger conversation stays only in the feed.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import {
  HQ_INTAKE_KIND,
  hqIntakeIsRouterCard,
  readHqIntake,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'

export type HqPlusRouterCard = { item: PulseInboxItem; intake: HqIntake }

/** An open Router card, or null. Why (T7 routes every To work card): only the router's own kind. */
export function hqPlusRouterCardOf(
  item: PulseInboxItem | null | undefined
): HqPlusRouterCard | null {
  if (!item || item.kind !== HQ_INTAKE_KIND || item.doneAt !== null || isIncomingReview(item)) {
    return null
  }
  const intake = readHqIntake(item.refId)
  return intake && hqIntakeIsRouterCard(intake) ? { item, intake } : null
}

export function hqPlusRouterCards(items: readonly PulseInboxItem[]): HqPlusRouterCard[] {
  return items
    .flatMap((item) => hqPlusRouterCardOf(item) ?? [])
    .sort((a, b) => b.item.createdAt - a.item.createdAt)
}

/** «Send» goes straight to the router's pick; a new chat, no pick, or a pick that answered «не моё»
 *  (router v2 T5) needs the owner's choice. */
export function hqPlusRouterSendsTo(intake: HqIntake): string | null {
  const target = intake.route?.target
  return target && target !== 'new' && !intake.notMine?.some((no) => no.chat === target)
    ? target
    : null
}

/** Router v4 T5: the one «why here» line of a card — the anchor resolver's chain when it found the very chat
 *  that has the card (that is the proof), else the router's own why; when the anchor found another chat,
 *  both, so the owner sees the disagreement. After a «not mine» the router's why is about its first pick,
 *  not the chat that has the card now, so it says so (Codex r1). */
export function hqPlusRouterWhyLine(intake: HqIntake): string | null {
  if (intake.deliveryPending) {
    return 'Delivering — the chat has not taken it yet. No second copy is sent.'
  }
  if (intake.noChat?.wait && !intake.sent && !intake.taken) {
    return 'Waiting for the delivery of the previous message. It then goes to the same HQ chat by itself.'
  }
  const route = intake.route
  if (!route) {
    return null
  }
  // Why notMine: a refused offer with no runner-up clears `sent`; the card then asks, it has no chat.
  const refused = (intake.notMine ?? []).some((chat) => chat.chat === route.target)
  const at = intake.sent?.chat ?? (refused ? null : route.target)
  const anchor = route.anchor?.why ? route.anchor : null
  if (anchor?.target && anchor.target === at) {
    return anchor.why
  }
  const own = route.why ? (route.target === at ? route.why : `first pick: ${route.why}`) : ''
  const found = anchor?.target ? `anchor: ${anchor.why}` : ''
  return [own, found].filter(Boolean).join(' · ') || anchor?.why || null
}

/** Router v2 T5: the runner-ups still worth offering — not the chat that has it, none that said «не моё». */
export function hqPlusRouterOthers(
  intake: HqIntake
): NonNullable<HqIntake['route']>['alternatives'] {
  return (intake.route?.alternatives ?? []).filter(
    (other) =>
      other.sessionId !== intake.sent?.chat &&
      !intake.notMine?.some((no) => no.chat === other.sessionId)
  )
}

/** Where the chat sits, so a closed one can be reopened: the worktree whose tab holds the session. */
export function hqPlusWorktreeOfSession(
  tabsByWorktree: Readonly<
    Record<string, readonly { contentType?: string; entityId?: string | null }[] | undefined>
  >,
  sessionId: string
): string | null {
  const matches = chatWorktrees(tabsByWorktree, sessionId)
  return matches.length === 1 ? matches[0] : null
}

function chatWorktrees(
  tabsByWorktree: Parameters<typeof hqPlusWorktreeOfSession>[0],
  sessionId: string
) {
  return Object.keys(tabsByWorktree).filter((id) =>
    tabsByWorktree[id]?.some(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
  )
}

/** Custom build (hq-router T4, owner 26.11): where to reopen a done or closed chat for «Send» — its tab,
 *  else the worktree the router read it in; '' leaves it unopened. */
export function hqPlusRouterChatWorktree(
  tabsByWorktree: Parameters<typeof hqPlusWorktreeOfSession>[0],
  sessionId: string,
  known: string | null | undefined
): string {
  const matches = chatWorktrees(tabsByWorktree, sessionId)
  if (matches.length > 1) {
    throw new Error('Several workspaces show this chat. Choose its exact workspace.')
  }
  return matches[0] ?? known ?? ''
}
