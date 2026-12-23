import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusRowName, hqPlusRowText } from './hq-plus-row-text'
import { hqPlusFirstLine } from './hq-plus-work-view'
import { useHqPlusChatChip, type HqPlusChatChip } from './use-hq-plus-chat-chip'
import { useHqPlusLeadSummary } from './use-hq-plus-last-reply'
import { hqPlusDraftTitle } from './hq-plus-draft-chip'
import { HqPlusRowActions } from './HqPlusRowActions'
import type { HqPlusWorkActions } from './HqPlusWork'
import {
  HqPlusBoardRow,
  HqPlusProjectChip,
  HqPlusRow,
  HqPlusStatusChip,
  type HqPlusRowChip
} from '../../../../../shared/hq-plus-views/HqPlusBoardRow'

export { HqPlusProjectChip as ProjectChip }

const idle = (): string => translate('auto.hqPlus.side.nothing', 'Idle')

function chipOf(
  chip: HqPlusChatChip | null,
  draft: string | null | undefined
): HqPlusRowChip | null {
  return chip && { label: chip.label, tone: chip.tone, title: hqPlusDraftTitle(chip, draft) }
}

export function StatusChip({
  chip,
  draft
}: {
  chip: HqPlusChatChip | null
  draft?: string | null
}): React.JSX.Element {
  return <HqPlusStatusChip chip={chipOf(chip, draft)} idle={idle()} />
}

export function WorkRow({
  row,
  actions,
  board,
  lead = false
}: {
  lead?: boolean
  row: HqPlusTreeRow
  actions: HqPlusWorkActions
  board: boolean
}): React.JSX.Element {
  const { item } = row
  const title = useHqChatTitle(item)
  const { chip: real, live, reply, waitingFor } = useHqPlusChatChip(item, actions.now, true)
  const leadSession =
    lead && item.kind === 'chat' && item.tab.contentType === 'agent-session'
      ? item.tab.entityId
      : null
  const leadSummary = useHqPlusLeadSummary(leadSession)
  const { draft, urgency, chip, under, last, mr } = hqPlusRowText({
    item,
    lead,
    board,
    reply,
    state: { chip: real, waitingFor },
    leadSummary,
    actions
  })
  const shown = {
    project: actions.slugOf(item),
    projectColor: actions.colorOf(item),
    depth: row.depth,
    childCount: row.children,
    chip: chipOf(chip, draft),
    idle: idle(),
    mr,
    lead,
    urgent: urgency,
    you: item.group === 'needs',
    live,
    picked: actions.picked === item.key,
    onOpen: () => actions.onOpen(item)
  }
  if (!board) {
    return (
      <HqPlusRow
        {...shown}
        name={title}
        tile={null}
        title={reply ? hqPlusFirstLine(reply)?.slice(0, 300) : undefined}
        last={last}
        age={item.sortAt ? formatRelativeTime(item.sortAt, actions.now) : ''}
      />
    )
  }
  return (
    <HqPlusBoardRow
      row={{
        ...shown,
        name: hqPlusRowName(item, title, actions),
        tile: actions.tileOf(item),
        title: shown.project,
        // Custom build (board-no-text, owner 23.12): the board names chats; their words are read in the chat.
        last: '',
        age: item.sortAt ? hqPlusShortAge(item.sortAt, actions.now) : ''
      }}
      actions={
        <HqPlusRowActions
          item={item}
          title={title}
          actions={lead && actions.launch ? { ...actions, newChatWorktreeOf: undefined } : actions}
        />
      }
      wait={
        under.wait && {
          label: under.wait.who
            ? translate('auto.hqPlus.board.awaiting', 'Waiting for {{who}}', {
                who: under.wait.who
              })
            : translate('auto.hqPlus.board.waits', 'Waiting'),
          text: under.wait.text,
          folds: !!under.wait.who
        }
      }
    />
  )
}
