// Custom build (hq-plus-work-view, owner 06.11): HQ+'s «Work» view — the «By work» tree on the whole
// screen. «Needs you» on top (the tree's chats that wait on the owner, each opens on the right), then a
// block per lead with its chats as a table, and the work's chats closed today folded at the bottom.
// Facts only: the last report is the chat's own first line, the MR the one its reply names.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { Input } from '@/components/ui/input'
import { boardSections, type BoardProject } from './hq-plus-board-projects'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusTreeRow } from './hq-plus-chat-tree'
import {
  HQ_PLUS_WORK_CLOSED_HEADING,
  type HqPlusWorkModel,
  type HqPlusWorkRun
} from './hq-plus-work-view'
import { useHqPlusChatChip } from './use-hq-plus-chat-chip'
import { hqPlusDraftChip } from './hq-plus-draft-chip'
import type { HqPlusOtherWait } from './HqPlusSideQueues'
import type { HqPlusTile } from './HqPlusChatRow'
import type { HqPlusChatCloser } from './HqPlusCloseChat'
import { HqPlusRunHeader } from './HqPlusRunHeader'
import {
  readHqPlusBoardFolds,
  saveHqPlusBoardFold,
  type HqPlusBoardFold
} from './hq-plus-board-folds'
import { boardUrgency, WorkRow, ProjectChip, StatusChip, lastReportOf } from './HqPlusWorkRow'
export { lastReportOf }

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
  leadLabelOf?: (item: HqChatItem) => string | undefined
  launch?: (repoId: string, parent?: HqChatItem) => React.ReactNode
  activePlanOf?: (item: HqChatItem) => boolean
  isWaiting?: (item: HqChatItem) => boolean
  ownerWaitOf?: (item: HqChatItem) => string | undefined
  planTitleOf?: (item: HqChatItem) => string | undefined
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

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** Custom build (hq-plus-draft-status): the group's counts stay by the real state; drafts get their own. */
function draftsIn(rows: readonly HqPlusTreeRow[], actions: HqPlusWorkActions): string | null {
  const count = rows.filter((row) => actions.draftOf?.(row.item)?.trim()).length
  return count > 0 ? plural(count, 'draft', 'drafts') : null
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

function Run({
  run,
  actions,
  board
}: {
  run: HqPlusWorkRun
  actions: HqPlusWorkActions
  board: boolean
}): React.JSX.Element {
  // Owner 21.12: open by default; only his own fold closes it, kept per lead across refreshes.
  const [fold, setFold] = useState<HqPlusBoardFold | null>(
    () => readHqPlusBoardFolds()[run.key] ?? null
  )
  const expanded = fold === null
  const { counts } = run
  const foldable = (row: HqPlusTreeRow) =>
    board &&
    !!run.hub &&
    (row.depth > 0 || row.earlier) &&
    row.item.group !== 'needs' &&
    row.item.key !== actions.picked &&
    !boardUrgency(row.item) &&
    !actions.isWaiting?.(row.item) &&
    !actions.waitOf(row.item) &&
    !actions.ownerWaitOf?.(row.item) &&
    !actions.draftOf?.(row.item)?.trim()
  const canFold = run.rows.some(foldable)
  const rows = expanded || !canFold ? run.rows : run.rows.filter((row) => !foldable(row))
  const known = new Set(fold?.keys)
  // New = opened after the fold; a chat that already existed and only joined the lead later is not.
  const fresh = fold
    ? run.rows.filter(
        (row) => foldable(row) && !known.has(row.item.key) && row.item.placedAt > fold.at
      ).length
    : 0
  const toggle = (): void => {
    const next = expanded ? { at: Date.now(), keys: run.rows.map((row) => row.item.key) } : null
    saveHqPlusBoardFold(run.key, next)
    setFold(next)
  }
  const children = run.rows.filter((row) => row.depth > 0 && !row.earlier).length
  const summary = actions.launch
    ? children
      ? plural(children, 'worker', 'workers')
      : plural(counts.chats, 'chat', 'chats')
    : [
        plural(counts.chats, 'chat', 'chats'),
        plural(counts.projects, 'project', 'projects'),
        counts.working > 0 ? `${counts.working} working` : null,
        counts.needsYou > 0 ? `${counts.needsYou} needs you` : null,
        draftsIn(run.rows, actions)
      ]
        .filter(Boolean)
        .join(' · ')
  return (
    <section className={board && actions.launch ? 'hqw-team' : 'hqw-run'}>
      <HqPlusRunHeader
        run={run}
        actions={actions}
        board={board}
        expanded={expanded}
        summary={summary}
        fresh={fresh}
        onToggle={canFold ? toggle : undefined}
      />
      <div className="hqw-table">
        {!board || !actions.launch ? (
          <div className="hqw-tr hqw-hd" aria-hidden="true">
            <span>{translate('auto.hqPlus.work.col.chat', 'Chat')}</span>
            <span>{translate('auto.hqPlus.work.col.project', 'Project')}</span>
            <span>{translate('auto.hqPlus.work.col.status', 'Status')}</span>
            <span>{translate('auto.hqPlus.work.col.last', 'Last report')}</span>
            <span>{translate('auto.hqPlus.work.col.mr', 'MR')}</span>
            <span className="hqw-age">{translate('auto.hqPlus.work.col.age', 'Age')}</span>
          </div>
        ) : null}
        {rows.map((row) => (
          <WorkRow
            key={row.item.key}
            row={row}
            actions={actions}
            board={board}
            lead={board && run.hub === row.item}
          />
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
  projects,
  personalChat,
  board = false
}: {
  /** Custom build (hq-router T4): rows pinned above the tree — «👾 Router». */
  pinned?: React.ReactNode
  projects?: readonly BoardProject[]
  personalChat?: React.ReactNode
  model: HqPlusWorkModel
  actions: HqPlusWorkActions
  /** Custom build (hq-plus-work-view, owner 07.11): «+ Chat» — a new chat in any project from Work. */
  newChat?: React.ReactNode
  /** Board layout (T5): the tree sits in the middle zone, so its table drops the project column. */
  board?: boolean
}): React.JSX.Element {
  const [showClosed, setShowClosed] = useState(false)
  const [showOther, setShowOther] = useState(false)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const { active, other } = boardSections(
    projects ?? [],
    needle,
    actions,
    (item) => !!boardUrgency(item)
  )
  const loose = model.loose ?? []
  const card = (project: BoardProject): React.JSX.Element => {
    const leads = project.runs.flatMap(({ hub }) => (hub ? [hub] : []))
    const target = leads.length === 1 ? leads[0] : null
    const heading = (
      <>
        <span className="hqw-slug">
          {project.slug === project.name
            ? translate('auto.hqPlus.work.col.project', 'Project')
            : project.slug}
        </span>
        <strong>{project.name}</strong>
      </>
    )
    return (
      <section
        key={project.repoId}
        className="hqw-run hqw-project"
        data-active={active.includes(project)}
      >
        <header className="hqw-project-h">
          {target ? (
            <button type="button" className="hqw-identity" onClick={() => actions.onOpen(target)}>
              {heading}
            </button>
          ) : (
            <div className="hqw-identity">{heading}</div>
          )}
          {!leads.some((lead) => lead.repoId === project.repoId)
            ? actions.launch?.(project.repoId)
            : null}
        </header>
        {project.runs.map((run) => (
          <Run key={run.key} run={run} actions={actions} board />
        ))}
      </section>
    )
  }
  return (
    <div
      className={board ? 'hqw hqw-board' : 'hqw'}
      aria-label={translate('auto.hqPlus.work.label', 'Work')}
    >
      {/* Router sticky (owner 27.11): «+ Chat» and «👾 Router» stay on top while the tree scrolls under them. */}
      {newChat || pinned || projects ? (
        <div className="hqw-pin">
          {newChat || projects ? (
            <div className="hqw-bar">
              {projects ? (
                <Input
                  type="search"
                  density="compact"
                  className="hqw-search"
                  aria-label={translate('auto.hqPlus.board.search', 'Find a project or lead')}
                  placeholder={translate('auto.hqPlus.board.search', 'Find a project or lead')}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    setShowOther(false)
                  }}
                />
              ) : null}
              {newChat}
            </div>
          ) : null}
          {pinned}
        </div>
      ) : null}
      {!board && model.needsYou.length > 0 ? (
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
      {!board && model.runs.length === 0 ? (
        <p className="hqp-empty hqp-quiet">
          {translate(
            'auto.hqPlus.work.empty',
            'No chat has started others yet. A lead chat and its workers show here.'
          )}
        </p>
      ) : null}
      {projects
        ? active.map(card)
        : model.runs.map((run) => <Run key={run.key} run={run} actions={actions} board={board} />)}
      {board ? (
        <section className="hqw-run hqw-loose">
          <header className="hqw-run-h">
            <span className="hqw-rk">{translate('auto.hqPlus.board.noLead', 'NO LEAD')}</span>
            <span className="hqw-rs">
              {[
                plural(loose.length, 'chat', 'chats'),
                loose.some((row) => row.item.group === 'working')
                  ? `${loose.filter((row) => row.item.group === 'working').length} working`
                  : null,
                draftsIn(loose, actions)
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {personalChat}
          </header>
          <div className="hqw-table">
            {loose.map((row) => (
              <WorkRow key={row.item.key} row={row} actions={actions} board />
            ))}
          </div>
        </section>
      ) : null}
      {projects && !active.length && needle ? (
        <p className="hqp-empty hqp-quiet">
          {translate('auto.hqPlus.side.newChatNone', 'no such project')}
        </p>
      ) : null}
      {!needle && other.length > 0 ? (
        <>
          <button
            type="button"
            className="hqp-idle-h hqw-closed-h"
            aria-expanded={showOther}
            onClick={() => setShowOther(!showOther)}
          >
            <span className="hqp-caret" data-open={showOther} aria-hidden="true">
              ▸
            </span>
            {translate('auto.hqPlus.board.otherProjects', 'Other projects')} · {other.length}
          </button>
          {showOther ? other.map(card) : null}
        </>
      ) : null}
      {!needle && model.closedActiveToday.length > 0 ? (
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
