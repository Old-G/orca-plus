// Custom build (hq-board-fold, owner 02.12): the Board's column is a stack of folding blocks, as in an
// editor's side bar — Approve on top (always there, «Nothing to approve» when empty: approve-first, owner
// 03.12), then Activity, what else waits for the owner (Your move, Notes) and the feed. No grip: a block folds to its title line and the open ones share the height. Approve is ONE block
// for every kind of card (outgoing messages, command permissions, merges…): open by default, folded only by
// the owner's click (kept between restarts), never by a new card (approve-section, owner 02.12).
import { memo, useEffect, useRef, useState } from 'react'
import type { HqPlusProjectFeed as Feed } from '../../../../../shared/hq-plus-project-cards'
import { onBoardApproval } from './hq-plus-layout'
import { IncomingModeControl } from './IncomingModeControl'
import { HqPlusInbox } from './HqPlusInbox'
import { hqPlusInboxPartCounts, type HqPlusInboxPart } from './hq-plus-inbox'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'
import { observeHqPlusNewRows } from './use-hq-plus-new-marks'

export type HqPlusFoldId = 'activity' | 'approve' | 'asks' | 'notes' | 'feed'

const FOLD_KEY = 'orca-plus.hq-plus-fold.'

export function readHqPlusFold(id: HqPlusFoldId): boolean {
  try {
    return localStorage.getItem(FOLD_KEY + id) !== 'closed'
  } catch {
    return true
  }
}

function saveHqPlusFold(id: HqPlusFoldId, open: boolean): void {
  try {
    if (open) {
      localStorage.removeItem(FOLD_KEY + id)
    } else {
      localStorage.setItem(FOLD_KEY + id, 'closed')
    }
  } catch {
    // Why: a window without storage keeps the fold until it closes.
  }
}

/** One block of the column: a title line that folds it, and its body. `locked` keeps it open. */
export function HqPlusFold({
  id,
  title,
  count,
  locked = false,
  bodyClass,
  keepMounted = false,
  action,
  children
}: {
  id: HqPlusFoldId
  title: string
  count?: number
  locked?: boolean
  bodyClass?: string
  /** Folded, the body is hidden, not removed: an unsent edit inside it survives the fold. */
  keepMounted?: boolean
  action?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const [stored, setStored] = useState(() => readHqPlusFold(id))
  useEffect(() => {
    if (id === 'approve') {
      return onBoardApproval(() => {
        saveHqPlusFold(id, true)
        setStored(true)
      })
    }
    return undefined
  }, [id])
  const open = locked || stored
  const toggle = (): void => {
    if (locked) {
      return
    }
    saveHqPlusFold(id, !stored)
    setStored(!stored)
  }
  const trigger = (
    <button
      type="button"
      className="hqb-fold-h"
      aria-expanded={open}
      aria-disabled={locked || undefined}
      onClick={toggle}
    >
      <span className="hqb-fold-chev" aria-hidden="true">
        {open ? '▾' : '▸'}
      </span>
      <span className="hqb-fold-t">{title}</span>
      {count !== undefined && count > 0 ? <span className="hqpc-n">{count}</span> : null}
    </button>
  )
  return (
    <section
      className="hqb-fold"
      data-fold={id}
      data-open={open ? 'true' : 'false'}
      data-empty={count === 0 ? 'true' : undefined}
      aria-label={title}
    >
      {action ? (
        <div className="hqb-fold-tools flex min-w-0 shrink-0 items-center justify-between gap-1">
          {trigger}
          {action}
        </div>
      ) : (
        trigger
      )}
      {open || keepMounted ? (
        <div className={bodyClass ? `hqb-fold-b ${bodyClass}` : 'hqb-fold-b'} hidden={!open}>
          {children}
        </div>
      ) : null}
    </section>
  )
}

/** How many rows wait for the owner: Approves, chats that ask, the lines of «Your move» and the notes. */
export function hqPlusDockCount(feed: Feed): number {
  const counts = hqPlusInboxPartCounts(feed)
  return counts.approve + counts.asks + counts.notes
}

/** One waiting block's list; its rows lose their NEW mark when seen here, as in the feed. */
const DockList = memo(function DockList({
  feed,
  part,
  ctx
}: {
  feed: Feed
  part: HqPlusInboxPart
  ctx: HqPlusProjectCardContext
}): React.JSX.Element {
  const scroller = useRef<HTMLDivElement>(null)
  const { newKeys, markSeen } = ctx.log
  useEffect(() => {
    const element = scroller.current
    return element && newKeys ? observeHqPlusNewRows(element, markSeen) : undefined
  }, [newKeys, markSeen, feed])
  return <HqPlusInbox ref={scroller} feed={feed} filter="all" part={part} emptyText="" ctx={ctx} />
})

/** `dockFeed` must be built with the «All» filter: the waiting blocks do not follow the chip above. */
export function HqPlusBoardColumn({
  activity,
  window: feedWindow,
  dockFeed,
  ctx
}: {
  activity: React.ReactNode
  window: React.ReactNode
  dockFeed: Feed
  ctx: HqPlusProjectCardContext
}): React.JSX.Element {
  const counts = hqPlusInboxPartCounts(dockFeed)
  const nothingWaits = counts.approve + counts.asks + counts.notes === 0
  return (
    <div className="hqb-col">
      <HqPlusFold
        id="approve"
        title="Approve"
        count={counts.approve}
        keepMounted
        action={<IncomingModeControl onChanged={ctx.log.onChanged} />}
      >
        {/* Why: the list mounts only with a card, so its «seen» set starts full and the search finds the
            feed's log first; the empty line is a plain paragraph. */}
        {counts.approve > 0 ? (
          <DockList feed={dockFeed} part="approve" ctx={ctx} />
        ) : (
          <p className="hqp-empty">Nothing to approve</p>
        )}
      </HqPlusFold>
      <HqPlusFold id="activity" title="Activity">
        {activity}
      </HqPlusFold>
      {counts.asks > 0 ? (
        <HqPlusFold id="asks" title="Your move" count={counts.asks}>
          <DockList feed={dockFeed} part="asks" ctx={ctx} />
        </HqPlusFold>
      ) : null}
      {counts.notes > 0 ? (
        <HqPlusFold id="notes" title="Notes" count={counts.notes}>
          <DockList feed={dockFeed} part="notes" ctx={ctx} />
        </HqPlusFold>
      ) : null}
      {nothingWaits ? <p className="hqp-empty hqp-quiet hqb-nothing">Nothing waits ✓</p> : null}
      <HqPlusFold id="feed" title="Feed" bodyClass="hqb-window">
        {feedWindow}
      </HqPlusFold>
    </div>
  )
}
