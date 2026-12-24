// Custom build (hq-router T4, owner 26.11): what «👾 Router» lists — every open Router card (a 👾 mark,
// a pasted link or text), newest first. A mention or a ledger conversation stays only in the feed.
import { isIncomingReview } from '../../../../../shared/hq-incoming-review'
import {
  HQ_INTAKE_KIND,
  hqIntakeIsRouterCard,
  readHqIntake,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import { ogeLastAt } from '../../../../../shared/oge-answer'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { parseSlackMessageRef } from '../../../../../shared/hq-waiting-replies'
import {
  HQ_WAITING_REPLY_KIND,
  readHqWaitingReplyRef,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import type { HqPlusLogItem } from '../../../../../shared/hq-plus-log'
import type { HqPlusLayout } from './hq-plus-layout'

export type HqPlusRouterCard = { item: PulseInboxItem; intake: HqIntake }
/** A person's answer to a chat's question that the owner passes himself. */
export type HqPlusRouterAnswer = { item: PulseInboxItem; reply: HqWaitingReplyRef }
export type HqPlusRouterEntry = HqPlusRouterCard | HqPlusRouterAnswer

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

/** What the Router page shows of a bell item. `manual`: the router is in Manual, so everything a person
 *  wrote is here; in Auto also what came in Manual (`byHand`) and still waits for the owner. */
function routerEntryOf(item: PulseInboxItem, manual: boolean): HqPlusRouterEntry | null {
  if (item.doneAt !== null || isIncomingReview(item)) {
    return null
  }
  if (item.kind === HQ_WAITING_REPLY_KIND) {
    const reply = readHqWaitingReplyRef(item.refId)
    return reply && (manual || reply.byHand) ? { item, reply } : null
  }
  const intake = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  return intake && (manual || intake.byHand || hqIntakeIsRouterCard(intake))
    ? { item, intake }
    : null
}

export function hqPlusRouterCards(
  items: readonly PulseInboxItem[],
  manual = false
): HqPlusRouterEntry[] {
  const entries = items.flatMap((item) => routerEntryOf(item, manual) ?? [])
  // Why: until the next poll an answer's message still has its own card; the answer's one stands for it.
  const answered = new Set(
    entries.flatMap((entry) => {
      const place = 'reply' in entry ? parseSlackMessageRef(entry.reply.replyLink) : null
      return place && 'reply' in entry
        ? [entry.reply.replyTs, ...(entry.reply.replyParts ?? [])].map(
            (ts) => `${place.channel}|${ts}`
          )
        : []
    })
  )
  return entries
    .filter(
      (entry) =>
        'reply' in entry ||
        // Why: a 🆕 asks for a new chat besides the answer, and a conversation may hold newer messages.
        entry.intake.newMark ||
        entry.intake.conversationId ||
        ![entry.intake.ts, ...(entry.intake.more ?? [])].every((ts) =>
          answered.has(`${entry.intake.channel}|${ts}`)
        )
    )
    .sort((a, b) => ogeLastAt(b.item) - ogeLastAt(a.item))
}

/** Whether this screen has the Router page and can read its cards; where not, the feed keeps them. */
export function hqPlusHasRouterPage(layout: HqPlusLayout, webClient: boolean): boolean {
  return !webClient && (layout === 'board' || layout === 'work' || layout === 'metro')
}

/** The feed beside the chats, without the cards that wait on the Router page. Why its rows and not the
 *  bell items: without its item an answer comes back as a line of the journal. */
export function hqPlusSideRows<T extends HqPlusLogItem>(rows: readonly T[], manual: boolean): T[] {
  return rows.filter((row) => {
    const entry =
      row.kind === 'card' && row.open && row.inbox ? routerEntryOf(row.inbox, manual) : null
    return !entry || !(manual || ('reply' in entry ? entry.reply : entry.intake).byHand)
  })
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
