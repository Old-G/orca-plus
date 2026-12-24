import { translate } from '@/i18n/i18n'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusWorkRun } from './hq-plus-work-view'
import { hqPlusRunHead, hqPlusRunHeading } from './hq-plus-work-text'
import {
  HqPlusRunHead,
  HqPlusRunTitle,
  type HqPlusRunFold
} from '../../../../../shared/hq-plus-views/HqPlusBoardCards'
import { HqPlusNewChatMenu } from './HqPlusNewChatMenu'
import type { HqPlusWorkActions } from './HqPlusWork'

function RunTitle({
  run,
  target,
  actions
}: {
  run: HqPlusWorkRun
  target: HqChatItem
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const title = useHqChatTitle(target)
  const kind = run.hub ? 'LEAD' : translate('auto.hqPlus.work.col.chat', 'Chat')
  const onOpen = (): void => actions.onOpen(target)
  if (actions.launch) {
    return <HqPlusRunTitle kind={kind} title={actions.leadLabelOf?.(target)} onOpen={onOpen} />
  }
  return (
    <HqPlusRunTitle
      kind={kind}
      {...hqPlusRunHeading(run, target, title, actions)}
      onOpen={onOpen}
    />
  )
}

export function HqPlusRunHeader({
  run,
  actions,
  board,
  summary,
  fold
}: {
  run: HqPlusWorkRun
  actions: HqPlusWorkActions
  board: boolean
  summary: string
  fold: HqPlusRunFold | null
}): React.JSX.Element {
  const newChatAnchor = hqPlusRunHead(run)
  return (
    <HqPlusRunHead
      title={newChatAnchor ? <RunTitle run={run} target={newChatAnchor} actions={actions} /> : null}
      summary={summary}
      fold={fold}
      actions={
        actions.launch ? (
          run.hub ? (
            actions.launch(run.hub.repoId, run.hub)
          ) : null
        ) : board && newChatAnchor && actions.newChatWorktreeOf?.(newChatAnchor) ? (
          <HqPlusNewChatMenu
            key={actions.newChatWorktreeOf(newChatAnchor) ?? ''}
            worktreeId={actions.newChatWorktreeOf(newChatAnchor) ?? ''}
            align="end"
          >
            <button type="button" className="hqp-pill hqw-run-new">
              {translate('auto.hqPlus.board.runNewChat', '+ chat')}
            </button>
          </HqPlusNewChatMenu>
        ) : null
      }
    />
  )
}
