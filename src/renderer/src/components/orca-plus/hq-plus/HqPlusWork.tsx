// Custom build (hq-plus-work-view, owner 06.11): HQ+'s «Work» view — the «By work» tree on the whole
// screen. «Needs you» on top (the tree's chats that wait on the owner, each opens on the right), then a
// block per lead with its chats as a table, and every closed chat of the day folded at the bottom.
// Facts only: the last report is the chat's own first line, the MR the one its reply names.
import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Input } from '@/components/ui/input'
import { boardSections, type BoardProject } from './hq-plus-board-projects'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import type { HqChatItem } from '../hq/hq-chat-list'
import { useHqChatTitle } from '../hq/HqChatAvatar'
import type { HqPlusWorkModel, HqPlusWorkRun } from './hq-plus-work-view'
import { useHqPlusChatChip } from './use-hq-plus-chat-chip'
import type { HqPlusOtherWait } from './HqPlusSideQueues'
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
import {
  HqPlusNeedCard,
  HqPlusNeeds,
  HqPlusWorkHeads
} from '../../../../../shared/hq-plus-views/HqPlusWorkParts'
import {
  hqPlusLooseCount,
  hqPlusNeedText,
  hqPlusRunCount,
  hqPlusRunSummary
} from './hq-plus-work-text'
import { HqPlusClosedToday } from './HqPlusClosedToday'
import { WorkRow } from './HqPlusWorkRow'
import { boardUrgency, hqPlusRowFolds, lastReportOf } from './hq-plus-row-text'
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

export function NeedCard({
  item,
  actions
}: {
  item: HqChatItem
  actions: HqPlusWorkActions
}): React.JSX.Element {
  const title = useHqChatTitle(item)
  const { reply } = useHqPlusChatChip(item, actions.now, true)
  return (
    <HqPlusNeedCard
      project={actions.slugOf(item)}
      color={actions.colorOf(item)}
      {...hqPlusNeedText(item, title, reply)}
      openWord={translate('auto.hqPlus.work.open', 'Open')}
      picked={actions.picked === item.key}
      onOpen={() => actions.onOpen(item)}
    />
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
  const { hidden, fold } = useHqPlusRunFold({
    run: run.key,
    rows: run.rows.map((row) => ({
      key: row.item.key,
      foldable: board && hqPlusRowFolds(run, row, actions),
      placedAt: row.item.placedAt
    })),
    clock: Date.now,
    store: hqPlusBoardFoldStore
  })
  const summary = actions.launch ? hqPlusRunCount(run) : hqPlusRunSummary(run, actions)
  return (
    <section className={board && actions.launch ? 'hqw-team' : 'hqw-run'}>
      <HqPlusRunHeader
        run={run}
        actions={actions}
        board={board}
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
        {!board || !actions.launch ? (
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
          <Run key={run.key} run={run} actions={actions} board />
        ))}
      </HqPlusProjectCard>
    )
  }
  return (
    <div
      className={board ? 'hqw hqw-board' : 'hqw'}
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
                {newChat}
              </>
            ) : null
          }
        >
          {pinned}
        </HqPlusBoardPin>
      ) : null}
      {!board && model.needsYou.length > 0 ? (
        <HqPlusNeeds
          label={translate('auto.hqPlus.work.needsYou', 'NEEDS YOU · {{count}}', {
            count: model.needsYou.length
          })}
        >
          {model.needsYou.map((item) => (
            <NeedCard key={item.key} item={item} actions={actions} />
          ))}
        </HqPlusNeeds>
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
        <HqPlusLooseCard
          label={translate('auto.hqPlus.board.noLead', 'NO LEAD')}
          summary={hqPlusLooseCount(loose, actions)}
          actions={personalChat}
        >
          {loose.map((row) => (
            <WorkRow key={row.item.key} row={row} actions={actions} board />
          ))}
        </HqPlusLooseCard>
      ) : null}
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
    </div>
  )
}
