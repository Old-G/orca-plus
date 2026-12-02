// Custom build (hq-plus-work-view, owner 06.11): HQ+'s «Work» view — the «By work» tree on the whole
// screen. «Needs you» on top (the tree's chats that wait on the owner, each opens on the right), then a
// block per lead with its chats as a table, and the work's chats closed today folded at the bottom.
// Facts only: the last report is the chat's own first line, the MR the one its reply names.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { hqPlusShortAge } from './hq-plus-short-age'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import {
  HQ_PLUS_WORK_CLOSED_HEADING,
  hqPlusFirstLine,
  hqPlusMrOf,
  type HqPlusWorkModel,
  type HqPlusWorkRun
} from './hq-plus-work-view'
import { useHqPlusChatChip, type HqPlusChatChip } from './use-hq-plus-chat-chip'
import { hqPlusDraftChip, hqPlusDraftTitle } from './hq-plus-draft-chip'
import type { HqPlusOtherWait } from './HqPlusSideQueues'
import type { HqPlusTile } from './HqPlusChatRow'
import type { HqPlusChatCloser } from './HqPlusCloseChat'
import { HqPlusNewChatMenu } from './HqPlusNewChatMenu'
import { HqPlusRowActions } from './HqPlusRowActions'

export type HqPlusWorkActions = {
  now: number
  /** The key of the chat open on the right. */
  picked: string | null
  onOpen: (item: HqChatItem) => void
  /** A closed chat comes back from History. */
  onOpenClosed: (session: HqLiveSession) => void
  slugOf: (item: HqChatItem) => string
  colorOf: (item: HqChatItem) => string | null
  /** The chat's tile as the Feed's cards draw it (letters + the project's colour). */
  tileOf: (item: HqChatItem) => HqPlusTile
  /** A project's colour by its HQ name, for a closed chat. */
  colorOfProject: (project: string | null) => string | null
  /** A chat's name from the dispatcher, for a lead that is not on view. */
  nameOf: (sessionId: string) => string | null
  /** What we wait for from a person on this chat's behalf. */
  waitOf: (item: HqChatItem) => HqPlusOtherWait | null
  /** T5e (board): × on a row — the same close the sidebar and the Feed use. */
  closerOf?: (item: HqChatItem) => HqPlusChatCloser
  /** T5e (board): the workspace a new chat of this chat's project opens in; null when there is none. */
  newChatWorktreeOf?: (item: HqChatItem) => string | null
  /** Custom build (hq-plus-draft-status): the owner's unsent words in this chat; null when none. */
  draftOf?: (item: HqChatItem) => string | null
  /** Custom build (hq-plus-draft-status): the same for a closed chat, by its session id. */
  draftOfSession?: (sessionId: string) => string | null
}

const TASK = /\b[A-Z][A-Z0-9]+-\d+\b/

export function lastReportOf(item: HqChatItem, reply: string | null): string | null {
  return (
    hqPlusFirstLine(reply ?? item.card?.lastAgentMessage) ??
    hqPlusFirstLine(item.card?.askSummary) ??
    null
  )
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** Custom build (hq-plus-draft-status): the group's counts stay by the real state; drafts get their own. */
function draftsIn(rows: readonly HqPlusTreeRow[], actions: HqPlusWorkActions): string | null {
  const count = rows.filter((row) => actions.draftOf?.(row.item)?.trim()).length
  return count > 0 ? plural(count, 'draft', 'drafts') : null
}

function StatusChip({
  chip,
  draft
}: {
  chip: HqPlusChatChip | null
  draft?: string | null
}): React.JSX.Element {
  return chip ? (
    <span className="hqp-badge" data-tone={chip.tone} title={hqPlusDraftTitle(chip, draft)}>
      {chip.label}
    </span>
  ) : (
    <span className="hqw-faint">{translate('auto.hqPlus.side.nothing', 'Idle')}</span>
  )
}

function ProjectChip({ name, color }: { name: string; color: string | null }): React.JSX.Element {
  return (
    <span className="hqw-chip" style={color ? { color } : undefined} title={name}>
      {name}
    </span>
  )
}

export function NeedCard({
  item,
  actions
}: {
  item: HqChatItem
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const title = useHqChatTitle(item)
  const { reply } = useHqPlusChatChip(item, actions.now, true)
  const text = lastReportOf(item, reply)
  const task = TASK.exec(title)?.[0] ?? TASK.exec(text ?? '')?.[0] ?? title
  return (
    <div className="hqw-need" aria-current={actions.picked === item.key ? 'true' : undefined}>
      <span className="hqw-need-m">
        <span style={{ color: actions.colorOf(item) ?? undefined }}>{actions.slugOf(item)}</span>
        {' · '}
        {task}
      </span>
      <span className="hqw-need-t">{text ?? title}</span>
      <button type="button" className="hqw-open" onClick={() => actions.onOpen(item)}>
        {translate('auto.hqPlus.work.open', 'Open')}
      </button>
    </div>
  )
}

function WorkRow({
  row,
  actions,
  board
}: {
  row: HqPlusTreeRow
  actions: HqPlusWorkActions
  board: boolean
}): React.JSX.Element {
  const { item } = row
  const title = useHqChatTitle(item)
  const { chip: real, live, reply } = useHqPlusChatChip(item, actions.now, true)
  const draft = actions.draftOf?.(item) ?? null
  const chip = hqPlusDraftChip(real, draft)
  const waitsOn = actions.waitOf(item)
  const last =
    lastReportOf(item, reply) ??
    (waitsOn
      ? translate('auto.hqPlus.side.waitsFor', 'Waits for {{who}} · {{what}}', {
          who: waitsOn.who ?? translate('auto.hqPlus.side.someone', 'someone'),
          what: waitsOn.title
        })
      : null)
  const mr = hqPlusMrOf(reply ?? item.card?.lastAgentMessage)
  // T5c: the board's row wears the Feed card's look — the same .hqp-tile in the project's colour and the
  // chat's name — so the colour comes from --hqp-room, the one variable the Feed's tile reads.
  const tile = board ? actions.tileOf(item) : null
  const button = (
    <button
      type="button"
      className="hqw-tr"
      data-you={item.group === 'needs' ? 'true' : undefined}
      data-live={live ? 'true' : undefined}
      aria-current={actions.picked === item.key ? 'true' : undefined}
      title={
        board
          ? `${actions.slugOf(item)}${reply ? ` · ${hqPlusFirstLine(reply)?.slice(0, 300) ?? ''}` : ''}`
          : reply
            ? hqPlusFirstLine(reply)?.slice(0, 300)
            : undefined
      }
      style={tile?.color ? ({ '--hqp-room': tile.color } as React.CSSProperties) : undefined}
      data-tinted={tile?.color ? 'true' : undefined}
      onClick={() => actions.onOpen(item)}
    >
      <span className="hqw-nm" style={{ '--hqw-depth': row.depth } as React.CSSProperties}>
        {row.depth > 0 ? (
          <span className="hqw-hook" aria-hidden="true">
            ↳
          </span>
        ) : null}
        {tile ? (
          <span className="hqp-tile hqw-tile" aria-hidden="true">
            {tile.letters}
          </span>
        ) : null}
        {board ? (
          // T5g (owner 26.11): the tile's two letters do not say which project — its name sits under the chat's.
          <span className="hqw-nt">
            <span className="hqw-tt">{title}</span>
            <span className="hqw-proj">{actions.slugOf(item)}</span>
          </span>
        ) : (
          <span className="hqw-tt">{title}</span>
        )}
        {row.children > 0 ? <span className="hqp-pc-kids">{row.children}</span> : null}
      </span>
      <span>
        <ProjectChip name={actions.slugOf(item)} color={actions.colorOf(item)} />
      </span>
      <span>
        <StatusChip chip={chip} draft={draft} />
      </span>
      <span className="hqw-last">{last ?? ''}</span>
      <span className="hqw-mr">{mr ?? ''}</span>
      <span className="hqw-age">
        {item.sortAt
          ? board
            ? hqPlusShortAge(item.sortAt, actions.now)
            : formatRelativeTime(item.sortAt, actions.now)
          : ''}
      </span>
    </button>
  )
  if (!board) {
    return button
  }
  // Why a wrapper: the row is a button, and a button cannot hold the + and × buttons.
  return (
    <div
      className="hqw-row"
      style={tile?.color ? ({ '--hqp-room': tile.color } as React.CSSProperties) : undefined}
    >
      {button}
      <HqPlusRowActions item={item} title={title} actions={actions} />
    </div>
  )
}

function RunTitle({ lead }: { lead: HqChatItem }): React.JSX.Element {
  return <span className="hqw-rt">{useHqChatTitle(lead)}</span>
}

function Run({
  run,
  actions,
  board
}: {
  run: HqPlusWorkRun
  actions: HqPlusWorkActions
  board: boolean
}): React.JSX.Element {
  const { counts } = run
  // T5: a closed lead's card keeps «+ chat» too, in the project of its first open chat.
  const newChatAnchor = run.lead ?? run.hub ?? run.rows[0]?.item ?? null
  const summary = [
    plural(counts.chats, 'chat', 'chats'),
    plural(counts.projects, 'project', 'projects'),
    counts.working > 0 ? `${counts.working} working` : null,
    counts.needsYou > 0 ? `${counts.needsYou} needs you` : null,
    draftsIn(run.rows, actions)
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <section className="hqw-run">
      <header className="hqw-run-h">
        <span className="hqw-rk">LEAD</span>
        {run.lead ? (
          <RunTitle lead={run.lead} />
        ) : (
          <>
            <span className="hqw-rt">
              {(run.leadSession ? actions.nameOf(run.leadSession) : null) ??
                translate('auto.hqPlus.work.closedLead', 'A closed chat')}
            </span>
            <span className="hqw-faint">
              {translate('auto.hqPlus.work.leadNotOpen', 'not open')}
            </span>
          </>
        )}
        <span className="hqw-rs">{summary}</span>
        {board && newChatAnchor && actions.newChatWorktreeOf?.(newChatAnchor) ? (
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
      <div className="hqw-table">
        <div className="hqw-tr hqw-hd" aria-hidden="true">
          <span>{translate('auto.hqPlus.work.col.chat', 'Chat')}</span>
          <span>{translate('auto.hqPlus.work.col.project', 'Project')}</span>
          <span>{translate('auto.hqPlus.work.col.status', 'Status')}</span>
          <span>{translate('auto.hqPlus.work.col.last', 'Last report')}</span>
          <span>{translate('auto.hqPlus.work.col.mr', 'MR')}</span>
          <span className="hqw-age">{translate('auto.hqPlus.work.col.age', 'Age')}</span>
        </div>
        {run.rows.map((row) => (
          <WorkRow key={row.item.key} row={row} actions={actions} board={board} />
        ))}
      </div>
    </section>
  )
}

export function HqPlusWork({
  model,
  actions,
  newChat,
  pinned,
  board = false
}: {
  /** Custom build (hq-router T4): rows pinned above the tree — «👾 Router». */
  pinned?: React.ReactNode
  model: HqPlusWorkModel
  actions: HqPlusWorkActions
  /** Custom build (hq-plus-work-view, owner 07.11): «+ Chat» — a new chat in any project from Work. */
  newChat?: React.ReactNode
  /** Board layout (T5): the tree sits in the middle zone, so its table drops the project column. */
  board?: boolean
}): React.JSX.Element {
  const [showClosed, setShowClosed] = useState(false)
  return (
    <div
      className={board ? 'hqw hqw-board' : 'hqw'}
      aria-label={translate('auto.hqPlus.work.label', 'Work')}
    >
      {/* Router sticky (owner 27.11): «+ Chat» and «👾 Router» stay on top while the tree scrolls under them. */}
      {newChat || pinned ? (
        <div className="hqw-pin">
          {newChat ? <div className="hqw-bar">{newChat}</div> : null}
          {pinned}
        </div>
      ) : null}
      {model.needsYou.length > 0 ? (
        <section className="hqw-needs">
          <div className="hqw-needs-h">
            {translate('auto.hqPlus.work.needsYou', 'NEEDS YOU · {{count}}', {
              count: model.needsYou.length
            })}
          </div>
          <div className="hqw-needs-list">
            {model.needsYou.map((item) => (
              <NeedCard key={item.key} item={item} actions={actions} />
            ))}
          </div>
        </section>
      ) : null}
      {model.runs.length === 0 && !model.loose?.length ? (
        <p className="hqp-empty hqp-quiet">
          {translate(
            'auto.hqPlus.work.empty',
            'No chat has started others yet. A lead chat and its workers show here.'
          )}
        </p>
      ) : null}
      {model.runs.map((run) => (
        <Run key={run.key} run={run} actions={actions} board={board} />
      ))}
      {board && model.loose && model.loose.length > 0 ? (
        <section className="hqw-run hqw-loose">
          <header className="hqw-run-h">
            <span className="hqw-rk">{translate('auto.hqPlus.board.noLead', 'NO LEAD')}</span>
            <span className="hqw-rs">
              {[
                plural(model.loose.length, 'chat', 'chats'),
                model.loose.some((row) => row.item.group === 'working')
                  ? `${model.loose.filter((row) => row.item.group === 'working').length} working`
                  : null,
                draftsIn(model.loose, actions)
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </header>
          <div className="hqw-table">
            {model.loose.map((row) => (
              <WorkRow key={row.item.key} row={row} actions={actions} board />
            ))}
          </div>
        </section>
      ) : null}
      {model.closedActiveToday.length > 0 ? (
        <Collapsible open={showClosed} onOpenChange={setShowClosed}>
          <button
            type="button"
            className="hqp-idle-h hqw-closed-h"
            aria-expanded={showClosed}
            onClick={() => setShowClosed(!showClosed)}
          >
            <span className="hqp-caret" data-open={showClosed} aria-hidden="true">
              ▸
            </span>
            {translate('auto.hqPlus.work.closedActiveToday', HQ_PLUS_WORK_CLOSED_HEADING, {
              count: model.closedActiveToday.length
            })}
          </button>
          <CollapsibleContent animation="height">
            <div className="hqw-closed">
              {model.closedActiveToday.map((session) => (
                <button
                  key={session.sessionId}
                  type="button"
                  className="hqw-closed-row"
                  title={translate('auto.hqPlus.bringBackChat', 'Bring back chat')}
                  onClick={() => actions.onOpenClosed(session)}
                >
                  <span className="hqw-tt">
                    {session.name ?? translate('auto.hqPlus.chat', 'chat')}
                    {/* Custom build (hq-plus-draft-status): a closed chat keeps its unsent words. */}
                    {actions.draftOfSession?.(session.sessionId)?.trim() ? (
                      <>
                        {' '}
                        <StatusChip
                          chip={hqPlusDraftChip(
                            { label: translate('auto.hqPlus.work.closedChat', 'closed'), tone: '' },
                            actions.draftOfSession(session.sessionId)
                          )}
                          draft={actions.draftOfSession(session.sessionId)}
                        />
                      </>
                    ) : null}
                  </span>
                  {session.project ? (
                    <ProjectChip
                      name={session.project}
                      color={actions.colorOfProject(session.project)}
                    />
                  ) : (
                    <span />
                  )}
                  <span className="hqw-age">
                    {formatRelativeTime(session.lastActivityAt, actions.now)}
                  </span>
                </button>
              ))}
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  )
}
