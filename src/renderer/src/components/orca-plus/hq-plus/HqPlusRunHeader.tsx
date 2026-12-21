import { translate } from '@/i18n/i18n'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import { hqPlusWorkTopic, type HqPlusWorkRun } from './hq-plus-work-view'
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
  const plan = actions.planTitleOf?.(target)
  const topic = plan?.trim() || hqPlusWorkTopic(title)
  if (actions.launch) {
    return (
      <button type="button" className="hqw-run-open" onClick={() => actions.onOpen(target)}>
        <span className="hqw-rk">
          {run.hub ? 'LEAD' : translate('auto.hqPlus.work.col.chat', 'Chat')}
        </span>
        <span className="hqw-rt">{actions.leadLabelOf?.(target)}</span>
      </button>
    )
  }
  const projects = [...new Set(run.rows.map(({ item }) => actions.slugOf(item)))]
  const named = projects.filter((name) => name.toLowerCase() !== 'hq')
  const shown = named.length ? named : projects
  return (
    <button
      type="button"
      className="hqw-run-open"
      title={`${projects.join(' · ')} — ${topic}`}
      onClick={() => actions.onOpen(target)}
    >
      <span className="hqw-rk">
        {run.hub ? 'LEAD' : translate('auto.hqPlus.work.col.chat', 'Chat')}
      </span>
      <span className="hqw-rt">{topic}</span>
      <span className="hqw-projects">
        {shown.slice(0, 2).join(' · ')}
        {shown.length > 2 ? ` +${shown.length - 2}` : ''}
      </span>
    </button>
  )
}

export function HqPlusRunHeader({
  run,
  actions,
  board,
  expanded,
  onToggle,
  summary,
  fresh = 0
}: {
  run: HqPlusWorkRun
  actions: HqPlusWorkActions
  board: boolean
  expanded: boolean
  onToggle?: () => void
  summary: string
  /** Chats started under a folded lead since the owner folded it. */
  fresh?: number
}): React.JSX.Element {
  const newChatAnchor = run.hub ?? run.rows[0]?.item ?? null
  return (
    <header className="hqw-run-h">
      {newChatAnchor ? <RunTitle run={run} target={newChatAnchor} actions={actions} /> : null}
      {onToggle ? (
        <button type="button" className="hqw-rs" aria-expanded={expanded} onClick={onToggle}>
          <span className="hqp-caret" data-open={expanded} aria-hidden="true">
            ▸
          </span>
          {summary}
          {fresh > 0 ? (
            <span className="hqw-fresh">
              {translate('auto.hqPlus.board.freshWorkers', '+{{count}} new', { count: fresh })}
            </span>
          ) : null}
        </button>
      ) : (
        <span className="hqw-rs">{summary}</span>
      )}
      {actions.launch ? (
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
      ) : null}
    </header>
  )
}
