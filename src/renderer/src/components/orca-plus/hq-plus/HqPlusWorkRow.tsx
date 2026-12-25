import { translate } from '@/i18n/i18n'
import { hqPlusShortAge } from '../../../../../shared/hq-plus-short-age'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import { hqPlusRowName, hqPlusRowText } from './hq-plus-row-text'
import { useHqPlusChatChip } from './use-hq-plus-chat-chip'
import { useHqPlusLeadSummary } from './use-hq-plus-last-reply'
import { hqPlusRowChip } from './hq-plus-draft-chip'
import { useHqChatOutline } from './hq-owner-asks-store'
import { HqPlusRowActions } from './HqPlusRowActions'
import type { HqPlusWorkActions } from './HqPlusWork'
import { HqPlusBoardRow } from '../../../../../shared/hq-plus-views/HqPlusBoardRow'

const idle = (): string => translate('auto.hqPlus.side.nothing', 'Idle')

export function WorkRow({
  row,
  actions,
  lead = false
}: {
  lead?: boolean
  row: HqPlusTreeRow
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const { item } = row
  const title = useHqChatTitle(item)
  const { chip: real, live, reply, waitingFor } = useHqPlusChatChip(item, actions.now, true)
  const session =
    item.kind === 'chat' && item.tab?.contentType === 'agent-session' ? item.tab.entityId : null
  const leadSession = lead ? session : null
  const outline = useHqChatOutline(session)
  const leadSummary = useHqPlusLeadSummary(leadSession)
  const { draft, urgency, chip, under, mr } = hqPlusRowText({
    item,
    lead,
    reply,
    state: { chip: real, waitingFor },
    leadSummary,
    actions
  })
  return (
    <HqPlusBoardRow
      row={{
        project: actions.slugOf(item),
        projectColor: actions.colorOf(item),
        depth: row.depth,
        childCount: row.children,
        chip: hqPlusRowChip(chip, draft),
        idle: idle(),
        mr,
        lead,
        urgent: urgency,
        you: item.group === 'needs',
        live,
        picked: actions.picked === item.key,
        onOpen: () => actions.onOpen(item),
        name: hqPlusRowName(item, title, actions),
        tile: actions.tileOf(item),
        title: actions.slugOf(item),
        // Custom build (board-no-text, owner 23.12): the board names chats; their words are read in the chat.
        last: '',
        age: item.sortAt ? hqPlusShortAge(item.sortAt, actions.now) : ''
      }}
      outline={outline}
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
