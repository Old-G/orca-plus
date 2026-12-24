// Custom build (hq-plus-views): the Board on the phone page: the Mac's own cards and rows
// (src/shared/hq-plus-views), fed from what the Mac sent. Nothing of React Native here, so the desktop's
// tests can hold it against the Mac's Board.
import { useState } from 'react'
import {
  hqBoardSearch,
  type HqBoardProject,
  type HqBoardRoom,
  type HqBoardRow,
  type HqBoardRun
} from '../../../src/shared/hq-board-wire'
import { hqPlusShortAge } from '../../../src/shared/hq-plus-short-age'
import {
  HqPlusBoardPin,
  HqPlusLooseCard,
  HqPlusOtherProjects,
  HqPlusProjectCard,
  HqPlusRunHead,
  HqPlusRunTitle
} from '../../../src/shared/hq-plus-views/HqPlusBoardCards'
import { HqPlusBoardRow } from '../../../src/shared/hq-plus-views/HqPlusBoardRow'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import {
  useHqPlusRunFold,
  type HqPlusBoardFold,
  type HqPlusFoldStore
} from '../../../src/shared/hq-plus-views/hq-plus-run-fold'

type Translate = (key: string, fallback: string, values?: Record<string, string>) => string

function BoardRow({
  row,
  now,
  t,
  onOpen
}: {
  row: HqBoardRow
  now: number
  t: Translate
  onOpen: () => void
}) {
  return (
    <HqPlusBoardRow
      row={{
        name: row.name,
        project: row.project,
        projectColor: row.color,
        tile: { letters: row.letters, color: row.color },
        depth: row.depth,
        childCount: row.children ?? 0,
        chip: row.status,
        idle: t('board.idle', 'Idle'),
        // As on the Mac: the board names chats, their words are read in the chat.
        last: '',
        mr: row.mr,
        age: row.at ? hqPlusShortAge(row.at, now) : '',
        title: row.project,
        lead: row.lead,
        urgent: row.urgent,
        you: row.you,
        live: row.live,
        onOpen
      }}
      wait={
        row.wait && {
          label: row.wait.who
            ? t('board.waitingFor', 'Waiting for {{who}}', { who: row.wait.who })
            : t('board.waiting', 'Waiting'),
          text: row.wait.text,
          folds: !!row.wait.who
        }
      }
    />
  )
}

// For as long as the page is open: what it keeps on the phone is a fixed list the installed app must know.
const folds = new Map<string, HqPlusBoardFold>()
const foldStore: HqPlusFoldStore = {
  read: (run) => folds.get(run) ?? null,
  save: (run, fold) => {
    if (fold) {
      folds.set(run, fold)
    } else {
      folds.delete(run)
    }
  }
}

type RowsContext = {
  now: number
  /** When the Mac worked this board out: its rows are dated by the Mac's clock. */
  computedAt: number
  t: Translate
  onOpen: (row: HqBoardRow) => void
}

function LeadRun({ run, ctx }: { run: HqBoardRun; ctx: RowsContext }) {
  const { t, now, onOpen } = ctx
  const lead = run.rows.find((row) => row.lead)
  const head = lead ?? run.rows[0]
  const { hidden, fold } = useHqPlusRunFold({
    run: run.key,
    rows: run.rows.map(({ key, foldable, placedAt }) => ({
      key,
      foldable: foldable === true,
      placedAt: placedAt ?? 0
    })),
    clock: () => ctx.computedAt,
    store: foldStore
  })
  return (
    <section className="hqw-team">
      <HqPlusRunHead
        title={
          head ? (
            <HqPlusRunTitle
              kind={lead ? t('board.lead', 'LEAD') : t('board.chat', 'Chat')}
              title={run.title}
              onOpen={() => onOpen(head)}
            />
          ) : null
        }
        summary={run.count}
        fold={
          fold && {
            expanded: fold.expanded,
            fresh:
              fold.fresh > 0
                ? t('board.fresh', '+{{count}} new', { count: String(fold.fresh) })
                : null,
            onToggle: fold.toggle
          }
        }
      />
      <div className="hqw-table">
        {run.rows
          .filter((row) => !hidden.has(row.key))
          .map((row) => (
            <BoardRow key={row.key} row={row} now={now} t={t} onOpen={() => onOpen(row)} />
          ))}
      </div>
    </section>
  )
}

function ProjectCard({
  project,
  active,
  ctx
}: {
  project: HqBoardProject
  active: boolean
  ctx: RowsContext
}) {
  const leads = project.runs.flatMap((run) => run.rows.filter((row) => row.lead))
  const target = leads.length === 1 ? leads[0] : null
  return (
    <HqPlusProjectCard
      name={project.name}
      slug={project.slug}
      projectWord={ctx.t('board.project', 'Project')}
      active={active}
      onOpen={target ? () => ctx.onOpen(target) : undefined}
    >
      {project.runs.map((run) => (
        <LeadRun key={run.key} run={run} ctx={ctx} />
      ))}
    </HqPlusProjectCard>
  )
}

/** One room's Board: the Mac's cards in the Mac's order, under the Mac's search. */
export function MobileBoardRows({
  board,
  dark,
  searched,
  ...ctx
}: RowsContext & {
  board: HqBoardRoom
  dark: boolean
  /** The screen's own search already narrowed `board`. */
  searched: boolean
}) {
  const { t, now, onOpen } = ctx
  const [showOther, setShowOther] = useState(false)
  const [query, setQuery] = useState('')
  const { active, other } = hqBoardSearch(board, query)
  const { loose } = board
  const search = t('board.search', 'Find a project or lead')
  return (
    <div className={hqPlusRootClass(dark, 'hqp-phone-rows')}>
      <div className="hqw hqw-board" aria-label={t('board.work', 'Work')}>
        <HqPlusBoardPin
          bar={
            <input
              type="search"
              dir="auto"
              className="hqw-search"
              aria-label={search}
              placeholder={search}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setShowOther(false)
              }}
            />
          }
        />
        {active.map((project) => (
          <ProjectCard key={project.key} project={project} active ctx={ctx} />
        ))}
        <HqPlusLooseCard
          label={t('board.noLead', 'NO LEAD')}
          summary={
            // An older Mac sends no count, and a search leaves the Mac's count behind.
            (!searched && board.looseCount) ||
            `${loose.length} ${loose.length === 1 ? 'chat' : 'chats'}`
          }
        >
          {loose.map((row) => (
            <BoardRow key={row.key} row={row} now={now} t={t} onOpen={() => onOpen(row)} />
          ))}
        </HqPlusLooseCard>
        {!active.length && (query.trim() || (searched && !loose.length)) ? (
          <p className="hqp-empty hqp-quiet">{t('board.noMatch', 'no such project')}</p>
        ) : null}
        {other.length > 0 ? (
          <>
            <HqPlusOtherProjects
              label={`${t('board.other', 'Other projects')} · ${other.length}`}
              expanded={showOther}
              onToggle={() => setShowOther(!showOther)}
            />
            {showOther
              ? other.map((project) => (
                  <ProjectCard key={project.key} project={project} active={false} ctx={ctx} />
                ))
              : null}
          </>
        ) : null}
      </div>
    </div>
  )
}
