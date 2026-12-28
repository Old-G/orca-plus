// Custom build (board-on-phone, owner 22.12): what a board row says, worked out once — the Mac's row draws
// it and the publisher sends it to the phone.
import { translate } from '@/i18n/i18n'
import { hqBoardRowText, type HqBoardRowText } from '../../../../../shared/hq-board-row-text'
import type { HqStatusLine } from '../../../../../shared/hq-status-line'
import { reportUrgency } from '../../../../../shared/hq-report-urgency'
import type { LeadSummary } from '../../../../../shared/agent-session/requests/lead-summary-pin'
import type { HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusChatChip, HqPlusChatState } from './hq-plus-chat-state'
import { hqPlusDraftChip } from './hq-plus-draft-chip'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusMrOf, type HqPlusWorkRun } from './hq-plus-work-view'
import { hqPlusFirstLine, hqPlusWorkTopic } from '../../../../../shared/hq-work-topic'
import type { HqPlusWorkActions } from './HqPlusWork'

export function boardUrgency(
  item: HqChatItem,
  reply?: string | null
): ReturnType<typeof reportUrgency> {
  if (item.group === 'working' || item.group === 'needs') {
    return null
  }
  return reportUrgency(hqPlusFirstLine(reply ?? item.card?.lastAgentMessage) ?? '')
}

export function hqPlusRowName(
  item: HqChatItem,
  title: string,
  actions: Pick<HqPlusWorkActions, 'planTitleOf'>
): string {
  return actions.planTitleOf?.(item) || hqPlusWorkTopic(title)
}

/** Whether a lead's fold may hide this row: never the lead, nor a chat that needs or waits for someone. */
export function hqPlusRowFolds(
  { hub }: Pick<HqPlusWorkRun, 'hub'>,
  { item, depth, earlier }: HqPlusTreeRow,
  actions: Pick<
    HqPlusWorkActions,
    'picked' | 'isWaiting' | 'waitOf' | 'ownerWaitOf' | 'statusOf' | 'draftOf'
  >
): boolean {
  return (
    !!hub &&
    (depth > 0 || earlier) &&
    item.group !== 'needs' &&
    item.key !== actions.picked &&
    !boardUrgency(item) &&
    !actions.isWaiting?.(item) &&
    !actions.waitOf(item) &&
    !actions.ownerWaitOf?.(item) &&
    !actions.statusOf?.(item) &&
    !actions.draftOf?.(item)?.trim()
  )
}

export type HqPlusRowText = {
  draft: string | null
  urgency: ReturnType<typeof reportUrgency>
  chip: HqPlusChatChip | null
  under: HqBoardRowText
  /** What the chat asks of the owner. */
  ask: string | null
  /** The «last report» column; empty when another line of the row already says it. */
  last: string
  mr: string | null
}

function statusWait(
  status: HqStatusLine | null | undefined,
  wait: HqBoardRowText['wait']
): HqBoardRowText['wait'] {
  switch (status?.kind) {
    case 'overdue':
      return {
        who: null,
        text: translate('auto.hqPlus.board.overdueCheck', 'overdue check \u00b7 {{text}}', {
          text: status.text
        })
      }
    case 'quiet':
      return wait ?? { who: null, text: status.text }
    default:
      return wait
  }
}

export function hqPlusRowText({
  item,
  lead,
  reply,
  state,
  leadSummary,
  actions
}: {
  item: HqChatItem
  lead: boolean
  reply: string | null
  state: Pick<HqPlusChatState, 'chip' | 'waitingFor'>
  leadSummary: LeadSummary | undefined
  actions: Pick<HqPlusWorkActions, 'draftOf' | 'waitOf' | 'ownerWaitOf' | 'statusOf'>
}): HqPlusRowText {
  const { waitingFor } = state
  const draft = actions.draftOf?.(item) ?? null
  const urgency = boardUrgency(item, reply)
  const chip = hqPlusDraftChip(
    urgency
      ? { label: urgency, tone: urgency === 'WAITING FOR LEAD' ? 'waits' : 'move' }
      : state.chip,
    draft
  )
  const waitsOn = actions.waitOf(item)
  const report = hqPlusFirstLine(reply ?? item.card?.lastAgentMessage)
  const under = hqBoardRowText({
    lead,
    leadSummary,
    latest: item.card?.lastAgentMessage,
    reply,
    waitsOn,
    waitingFor
  })
  const ask =
    actions.ownerWaitOf?.(item) ??
    (item.group === 'needs'
      ? // A lead's own answer is already whole under its row.
        (hqPlusFirstLine(item.card?.askSummary) ?? (under.summary && !under.newer ? null : report))
      : null)
  const last =
    urgency && !draft?.trim()
      ? report?.replace(/^(?:WAITING FOR LEAD|NEEDS DECISION|BLOCKED)\b\s*[:·-]?\s*/i, '')
      : report
  return {
    draft,
    urgency,
    chip,
    under: {
      ...under,
      wait: statusWait(actions.statusOf?.(item), waitsOn || waitingFor !== last ? under.wait : null)
    },
    ask,
    last: last && last !== ask && !under.summary ? last : '',
    mr: hqPlusMrOf(reply ?? item.card?.lastAgentMessage)
  }
}
