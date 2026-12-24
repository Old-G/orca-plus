// Custom build (hq-board-fold, owner 02.12): the Board's column is a stack of folding blocks, as in an
// editor's side bar — Approve on top (always there, «Nothing to approve» when empty: approve-first, owner
// 03.12), then Activity, what else waits for the owner (Your move, Notes) and the feed. No grip: a block folds to its title line and the open ones share the height. Approve is ONE block
// for every kind of card (outgoing messages, command permissions, merges…): open by default, folded only by
// the owner's click (kept between restarts), never by a new card (approve-section, owner 02.12).
import { useEffect, useRef, useState } from 'react'
import type { HqPlusProjectFeed as Feed } from '../../../../../shared/hq-plus-project-cards'
import { onBoardApproval } from './hq-plus-layout'
import { IncomingModeControl } from './IncomingModeControl'
import { HqPlusInbox } from './HqPlusInbox'
import { hqPlusInboxPartCounts, type HqPlusInboxPart } from '../../../../../shared/hq-plus-inbox'
import type { HqPlusProjectCardContext } from './HqPlusProjectParts'
import { observeHqPlusNewRows } from './use-hq-plus-new-marks'
import {
  HqPlusBoardColumnView,
  HqPlusFoldView,
  type HqPlusColumnWords,
  type HqPlusFoldBlock,
  type HqPlusFoldId
} from '../../../../../shared/hq-plus-views/HqPlusBoardColumn'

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
  locked = false,
  ...block
}: HqPlusFoldBlock & { locked?: boolean }): React.JSX.Element {
  const { id } = block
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
  return <HqPlusFoldView {...block} open={open} locked={locked} onToggle={toggle} />
}

/** How many rows wait for the owner: Approves, chats that ask, the lines of «Your move» and the notes. */
export function hqPlusDockCount(feed: Feed): number {
  const counts = hqPlusInboxPartCounts(feed)
  return counts.approve + counts.asks + counts.notes
}

/** One waiting block's list; its rows lose their NEW mark when seen here, as in the feed. */
function DockList({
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
}

const WORDS: HqPlusColumnWords = {
  approve: 'Approve',
  activity: 'Activity',
  asks: 'Your move',
  notes: 'Notes',
  feed: 'Feed',
  nothingToApprove: 'Nothing to approve',
  nothingWaits: 'Nothing waits ✓'
}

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
  return (
    <HqPlusBoardColumnView
      Fold={HqPlusFold}
      words={WORDS}
      counts={counts}
      approveAction={<IncomingModeControl onChanged={ctx.log.onChanged} />}
      approve={<DockList feed={dockFeed} part="approve" ctx={ctx} />}
      activity={activity}
      asks={<DockList feed={dockFeed} part="asks" ctx={ctx} />}
      notes={<DockList feed={dockFeed} part="notes" ctx={ctx} />}
      feed={feedWindow}
    />
  )
}
