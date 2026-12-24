// Custom build (hq-plus-views): the Mac's Board column on the phone page — Approve, Activity, Your move,
// Notes, Feed — over the projects. Only what stands inside a block is the phone's own, given by the caller.
// Nothing of React Native here, so the desktop's tests can hold it against the Mac's column.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { HQ_PLUS_PROJECT_TODAY_LABEL } from '../../../src/shared/hq-plus-project-today'
import type { HqPlusInboxQueue, HqPlusInboxRow } from '../../../src/shared/hq-plus-inbox'
import type { HqPlusProjectCard } from '../../../src/shared/hq-plus-project-cards'
import {
  HqPlusActivityList,
  HqPlusBoardColumnView,
  HqPlusFeedStrip,
  HqPlusFeedTabs,
  HqPlusFoldView,
  type HqPlusActivityLine,
  type HqPlusFeedDrawer,
  type HqPlusFeedTab,
  type HqPlusFoldBlock,
  type HqPlusFoldId
} from '../../../src/shared/hq-plus-views/HqPlusBoardColumn'
import { hqPlusRootClass } from '../../../src/shared/hq-plus-views/hq-plus-look'
import { hqpColumnFind, hqpColumnRowId, type HqpPhoneColumn } from './hq-plus-phone-column'

// For as long as the page is open: what it keeps on the phone is a fixed list the installed app must know.
const kept: { closed: ReadonlySet<HqPlusFoldId>; tab: HqPlusFeedTab } = {
  closed: new Set(),
  tab: 'inbox'
}

function flipped<T>(set: ReadonlySet<T>, id: T): Set<T> {
  const next = new Set(set)
  if (!next.delete(id)) {
    next.add(id)
  }
  return next
}

const Folds = createContext<{
  closed: ReadonlySet<HqPlusFoldId>
  toggle: (id: HqPlusFoldId) => void
}>({ closed: new Set(), toggle: () => {} })

function PhoneFold(block: HqPlusFoldBlock) {
  const { closed, toggle } = useContext(Folds)
  // Why every block: an answer typed in a card survives the fold.
  return (
    <HqPlusFoldView
      {...block}
      keepMounted
      open={!closed.has(block.id)}
      onToggle={() => toggle(block.id)}
    />
  )
}

export type MobileColumnParts = {
  row: (
    row: HqPlusInboxRow,
    state: { open: boolean; flash: boolean; onToggle: () => void }
  ) => ReactNode
  chat: (
    chat: HqPlusInboxQueue['working'][number]['chat'],
    state: { open: boolean; onToggle: () => void }
  ) => ReactNode
  person: (person: HqPlusInboxQueue['persons'][number]['person']) => ReactNode
  project: (card: HqPlusProjectCard) => ReactNode
}

export function MobileBoardColumn({
  dark,
  column,
  activity,
  outgoing,
  focus,
  parts,
  t
}: {
  dark: boolean
  column: HqpPhoneColumn
  /** The lines, or the words said in their place. */
  activity: readonly HqPlusActivityLine[] | string
  /** Held messages the feed has no card for, and what the Mac said about them. */
  outgoing: { count: number; list: ReactNode; said: ReactNode }
  /** The card a notification opens. */
  focus: string | null
  parts: MobileColumnParts
  t: (key: string, fallback: string) => string
}) {
  const [closed, setClosed] = useState(kept.closed)
  const [tab, setTab] = useState(kept.tab)
  const [drawer, setDrawer] = useState<HqPlusFeedDrawer | null>(null)
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set())
  const [wanted, setWanted] = useState<string | null>(focus)
  const [shown, setShown] = useState<{ row: string } | null>(null)
  const fold = (next: ReadonlySet<HqPlusFoldId>): void => {
    kept.closed = next
    setClosed(next)
  }
  const pickTab = (next: HqPlusFeedTab): void => {
    kept.tab = next
    setTab(next)
  }
  // Why kept: the screen forgets the card in a moment, and its row can arrive later.
  useEffect(() => {
    if (focus) {
      setWanted(focus)
    }
  }, [focus])
  useEffect(() => {
    const place = wanted ? hqpColumnFind(column, wanted) : null
    if (!place) {
      return
    }
    fold(new Set([...closed].filter((id) => id !== place.block)))
    if (place.block === 'feed') {
      pickTab('inbox')
    }
    setOpenRows(new Set([...openRows, place.row]))
    setWanted(null)
    setShown({ row: place.row })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, column])
  useEffect(() => {
    if (!shown) {
      return
    }
    document.getElementById(`hqp-${shown.row}`)?.scrollIntoView({ block: 'center' })
    const timer = setTimeout(() => setShown(null), 1600)
    return () => clearTimeout(timer)
  }, [shown])
  const folds = useMemo(
    () => ({
      closed,
      toggle: (id: HqPlusFoldId) => fold(flipped(closed, id))
    }),
    [closed]
  )
  const opened = (id: string) => ({
    open: openRows.has(id),
    onToggle: () => setOpenRows(flipped(openRows, id))
  })
  const list = (rows: readonly HqPlusInboxRow[]): ReactNode =>
    rows.map((row) => {
      const id = hqpColumnRowId(row)
      return (
        <div key={id} id={`hqp-${id}`}>
          {parts.row(row, { ...opened(id), flash: shown?.row === id })}
        </div>
      )
    })
  const dock = (rows: readonly HqPlusInboxRow[], more?: ReactNode): ReactNode => (
    <div className="hqp-log hqpi hqb-dock-list scrollbar-sleek">
      {list(rows)}
      {more}
    </div>
  )
  const { queue } = column
  const { approve, asks, notes, feed } = column
  const empty = (text: string): ReactNode => <p className="hqp-empty">{text}</p>
  const around: Record<HqPlusFeedDrawer, () => ReactNode> = {
    wait: () =>
      queue.persons.length
        ? queue.persons.map(({ slug, person }) => (
            <div key={`${slug}:${person.name}`}>{parts.person(person)}</div>
          ))
        : empty('Nobody owes you anything.'),
    working: () =>
      queue.working.length
        ? queue.working.map(({ chat }) => (
            <div key={chat.key}>{parts.chat(chat, opened(chat.key))}</div>
          ))
        : empty('No chat works now.'),
    today: () => (
      <ul className="hqpc-today">
        {queue.today.map(({ slug, row }) => (
          <li key={row.id}>
            <span className="hqpc-tt">
              {new Date(row.at).toLocaleTimeString(undefined, {
                hour: '2-digit',
                minute: '2-digit'
              })}
            </span>
            <span>
              <b>{slug}</b> · <b>{HQ_PLUS_PROJECT_TODAY_LABEL[row.kind]}</b>
              {row.to ? <span className="hqpc-to"> → {row.to}</span> : null}
              <span className="hqpc-said">{row.text}</span>
            </span>
          </li>
        ))}
      </ul>
    )
  }
  return (
    <div className={hqPlusRootClass(dark, 'hqp-phone-rows')}>
      <Folds.Provider value={folds}>
        <HqPlusBoardColumnView
          Fold={PhoneFold}
          words={{
            approve: t('board.approve', 'Approve'),
            activity: t('board.activity', 'Activity'),
            asks: t('board.yourMove', 'Your move'),
            notes: t('board.notes', 'Notes'),
            feed: t('board.feed', 'Feed'),
            nothingToApprove: t('board.nothingToApprove', 'Nothing to approve'),
            nothingWaits: t('board.nothingWaits', 'Nothing waits ✓')
          }}
          counts={{
            approve: approve.length + outgoing.count,
            asks: asks.length,
            notes: notes.length
          }}
          approveExtra={outgoing.said}
          approve={dock(approve, outgoing.list)}
          activity={
            typeof activity === 'string' ? (
              <p className="hqp-empty hqp-quiet">{activity}</p>
            ) : activity.length ? (
              <HqPlusActivityList label={t('board.activity', 'Activity')} lines={activity} />
            ) : (
              <p className="hqp-empty hqp-quiet">{t('board.activityEmpty', 'nothing yet')}</p>
            )
          }
          asks={dock(asks)}
          notes={dock(notes)}
          feed={
            <>
              <HqPlusFeedTabs
                tab={tab}
                counts={{
                  inbox: approve.length + asks.length + notes.length + feed.length,
                  projects: column.projects.filter((card) => !card.unsorted).length
                }}
                onTab={pickTab}
              />
              {tab === 'inbox' ? (
                <div className="hqp-log hqpi scrollbar-sleek">
                  <HqPlusFeedStrip
                    drawer={drawer}
                    counts={{
                      wait: queue.waits,
                      working: queue.working.length,
                      today: queue.today.length
                    }}
                    onDrawer={(next) => setDrawer(drawer === next ? null : next)}
                  />
                  {drawer ? <section className="hqpi-drawer">{around[drawer]()}</section> : null}
                  {feed.length ? (
                    <section className="hqpi-group hqpi-stream">{list(feed)}</section>
                  ) : (
                    empty('Nothing else came in.')
                  )}
                </div>
              ) : (
                <div className="hqp-log hqpc-feed scrollbar-sleek">
                  {column.projects.length
                    ? // The blocks above list Approve and Your move, as on the Mac.
                      column.projects.map((card) => (
                        <div key={card.slug}>
                          {parts.project({ ...card, approve: [], you: [] })}
                        </div>
                      ))
                    : empty('Nothing goes on in this room today.')}
                </div>
              )}
            </>
          }
        />
      </Folds.Provider>
    </div>
  )
}
