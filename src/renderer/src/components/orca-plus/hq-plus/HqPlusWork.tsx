// Custom build (T5 board): the chat tree in the middle of the Board — a card per project with a block per
// lead and its chats, the chats no lead holds, and every closed chat of the day folded at the bottom.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Input } from '@/components/ui/input'
import { boardSections, type BoardProject } from './hq-plus-board-projects'
import { hqPlusBesideRows } from './hq-plus-beside-rows'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqStatusLine } from '../../../../../shared/hq-status-line'
import type { HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusWorkModel, HqPlusWorkRun } from './hq-plus-work-view'
import type { HqPlusOtherWait } from './hq-plus-queue-types'
import type { HqPlusTile } from './HqPlusChatRow'
import type { HqPlusChatCloser } from './HqPlusCloseChat'
import { HqPlusRunHeader } from './HqPlusRunHeader'
import { hqPlusBoardFoldStore } from './hq-plus-board-folds'
import {
  HqPlusBoardPin,
  HqPlusLooseCard,
  HqPlusOtherProjects,
  HqPlusProjectCard
} from '../../../../../shared/hq-plus-views/HqPlusBoardCards'
import { useHqPlusRunFold } from '../../../../../shared/hq-plus-views/hq-plus-run-fold'
import { HqPlusWorkHeads } from '../../../../../shared/hq-plus-views/HqPlusWorkParts'
import { hqPlusLooseCount, hqPlusRunCount, hqPlusRunSummary } from './hq-plus-work-text'
import { HqPlusOutlineSwitch } from './HqPlusOutlineSwitch'
import { HqPlusClosedToday } from './HqPlusClosedToday'
import { WorkRow } from './HqPlusWorkRow'
import { boardUrgency, hqPlusRowFolds } from './hq-plus-row-text'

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
  /** Custom build (hq-status-line): a silent chat waits, or its promised check is overdue. */
  statusOf?: (item: HqChatItem) => HqStatusLine | null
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

/** Custom build (P8): Progress left of the tree, a project's goals beside its card. */
export type HqPlusWorkBeside = {
  /** The projects with goals on view. */
  goals: readonly { repoId: string; name: string }[]
  draw: (repoIds: readonly string[]) => React.ReactNode
  foot: React.ReactNode
}

function Run({
  run,
  actions
}: {
  run: HqPlusWorkRun
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const { hidden, fold } = useHqPlusRunFold({
    run: run.key,
    rows: run.rows.map((row) => ({
      key: row.item.key,
      foldable: hqPlusRowFolds(run, row, actions),
      placedAt: row.item.placedAt
    })),
    clock: Date.now,
    store: hqPlusBoardFoldStore
  })
  const summary = actions.launch ? hqPlusRunCount(run) : hqPlusRunSummary(run, actions)
  return (
    <section className={actions.launch ? 'hqw-team' : 'hqw-run'}>
      <HqPlusRunHeader
        run={run}
        actions={actions}
        summary={summary}
        fold={
          fold && {
            expanded: fold.expanded,
            fresh:
              fold.fresh > 0
                ? translate('auto.hqPlus.board.freshWorkers', '+{{count}} new', {
                    count: fold.fresh
                  })
                : null,
            onToggle: fold.toggle
          }
        }
      />
      <div className="hqw-table">
        {!actions.launch ? (
          <HqPlusWorkHeads
            words={{
              chat: translate('auto.hqPlus.work.col.chat', 'Chat'),
              project: translate('auto.hqPlus.work.col.project', 'Project'),
              status: translate('auto.hqPlus.work.col.status', 'Status'),
              last: translate('auto.hqPlus.work.col.last', 'Last report'),
              mr: translate('auto.hqPlus.work.col.mr', 'MR'),
              age: translate('auto.hqPlus.work.col.age', 'Age')
            }}
          />
        ) : null}
        {run.rows
          .filter((row) => !hidden.has(row.item.key))
          .map((row) => (
            <WorkRow key={row.item.key} row={row} actions={actions} lead={run.hub === row.item} />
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
  beside
}: {
  /** Custom build (hq-router T4): rows pinned above the tree — «👾 Router». */
  pinned?: React.ReactNode
  projects?: readonly BoardProject[]
  personalChat?: React.ReactNode
  beside?: HqPlusWorkBeside | null
  model: HqPlusWorkModel
  actions: HqPlusWorkActions
  /** Custom build (hq-plus-work-view, owner 07.11): «+ Chat» — a new chat in any project. */
  newChat?: React.ReactNode
}): React.JSX.Element {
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
    return (
      <HqPlusProjectCard
        key={project.repoId}
        name={project.name}
        slug={project.slug}
        projectWord={translate('auto.hqPlus.work.col.project', 'Project')}
        active={active.includes(project)}
        onOpen={target ? () => actions.onOpen(target) : undefined}
        actions={
          !project.ledFromHq && !leads.some((lead) => lead.repoId === project.repoId)
            ? actions.launch?.(project.repoId)
            : null
        }
      >
        {project.runs.map((run) => (
          <Run key={run.key} run={run} actions={actions} />
        ))}
      </HqPlusProjectCard>
    )
  }
  const rows = beside ? hqPlusBesideRows(beside.goals, active, projects ?? [], needle) : null
  const row = (project: BoardProject): React.JSX.Element => {
    const ids = rows?.ofCard.get(project.repoId) ?? []
    return (
      <div className="hqs-row" key={project.repoId}>
        {ids.length > 0 ? beside?.draw(ids) : null}
        {card(project)}
      </div>
    )
  }
  return (
    <div
      className="hqw hqw-board"
      data-beside={beside ? 'true' : undefined}
      aria-label={translate('auto.hqPlus.work.label', 'Work')}
    >
      {/* Router sticky (owner 27.11): «+ Chat» and «👾 Router» stay on top while the tree scrolls under them. */}
      {newChat || pinned || projects ? (
        <HqPlusBoardPin
          bar={
            newChat || projects ? (
              <>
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
                <HqPlusOutlineSwitch />
                {newChat}
              </>
            ) : null
          }
        >
          {pinned}
        </HqPlusBoardPin>
      ) : null}
      {projects
        ? active.map(beside ? row : card)
        : model.runs.map((run) => <Run key={run.key} run={run} actions={actions} />)}
      {rows?.alone.map((id) => (
        <div className="hqs-row" key={id}>
          {beside?.draw([id])}
        </div>
      ))}
      <HqPlusLooseCard
        label={translate('auto.hqPlus.board.noLead', 'NO LEAD')}
        summary={hqPlusLooseCount(loose, actions)}
        actions={personalChat}
      >
        {loose.map((row) => (
          <WorkRow key={row.item.key} row={row} actions={actions} />
        ))}
      </HqPlusLooseCard>
      {projects && !active.length && needle ? (
        <p className="hqp-empty hqp-quiet">
          {translate('auto.hqPlus.side.newChatNone', 'no such project')}
        </p>
      ) : null}
      {!needle && other.length > 0 ? (
        <>
          <HqPlusOtherProjects
            label={`${translate('auto.hqPlus.board.otherProjects', 'Other projects')} · ${other.length}`}
            expanded={showOther}
            onToggle={() => setShowOther(!showOther)}
          />
          {showOther ? other.map(card) : null}
        </>
      ) : null}
      <HqPlusClosedToday
        sessions={model.closedActiveToday}
        actions={actions}
        hidden={needle !== ''}
      />
      {beside?.foot ? <div className="hqs-row">{beside.foot}</div> : null}
    </div>
  )
}
