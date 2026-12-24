// Custom build (hq-plus-views): the Board's column — Approve, Activity, Your move, Notes, Feed as folding
// blocks — as plain markup. The Mac and the phone page draw this same file: each brings its own cards.
import type { ComponentType, JSX, ReactNode } from 'react'

export type HqPlusFoldId = 'activity' | 'approve' | 'asks' | 'notes' | 'feed'

export type HqPlusFoldBlock = {
  id: HqPlusFoldId
  title: string
  count?: number
  bodyClass?: string
  /** Folded, the body is hidden, not removed: an unsent edit inside it survives the fold. */
  keepMounted?: boolean
  action?: ReactNode
  children: ReactNode
}

/** One block of the column: a title line that folds it, and its body. `locked` keeps it open. */
export function HqPlusFoldView({
  id,
  title,
  count,
  open,
  locked = false,
  onToggle,
  bodyClass,
  keepMounted = false,
  action,
  children
}: HqPlusFoldBlock & { open: boolean; locked?: boolean; onToggle: () => void }): JSX.Element {
  const trigger = (
    <button
      type="button"
      className="hqb-fold-h"
      aria-expanded={open}
      aria-disabled={locked || undefined}
      onClick={onToggle}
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

export type HqPlusColumnWords = Record<HqPlusFoldId | 'nothingToApprove' | 'nothingWaits', string>

/** The five blocks in the owner's order; Your move and Notes only while something is in them. */
export function HqPlusBoardColumnView({
  Fold,
  words,
  counts,
  approveAction,
  approve,
  approveExtra,
  activity,
  asks,
  notes,
  feed
}: {
  /** The side's own block: it keeps what is folded. */
  Fold: ComponentType<HqPlusFoldBlock>
  words: HqPlusColumnWords
  counts: { approve: number; asks: number; notes: number }
  approveAction?: ReactNode
  approve: ReactNode
  /** Said in Approve whether or not a card waits. */
  approveExtra?: ReactNode
  activity: ReactNode
  asks: ReactNode
  notes: ReactNode
  feed: ReactNode
}): JSX.Element {
  return (
    <div className="hqb-col">
      <Fold
        id="approve"
        title={words.approve}
        count={counts.approve}
        keepMounted
        action={approveAction}
      >
        {approveExtra}
        {/* Why: the list mounts only with a card, so its «seen» set starts full and the search finds the
            feed's log first; the empty line is a plain paragraph. */}
        {counts.approve > 0 ? approve : <p className="hqp-empty">{words.nothingToApprove}</p>}
      </Fold>
      <Fold id="activity" title={words.activity}>
        {activity}
      </Fold>
      {counts.asks > 0 ? (
        <Fold id="asks" title={words.asks} count={counts.asks}>
          {asks}
        </Fold>
      ) : null}
      {counts.notes > 0 ? (
        <Fold id="notes" title={words.notes} count={counts.notes}>
          {notes}
        </Fold>
      ) : null}
      {counts.approve + counts.asks + counts.notes === 0 ? (
        <p className="hqp-empty hqp-quiet hqb-nothing">{words.nothingWaits}</p>
      ) : null}
      <Fold id="feed" title={words.feed} bodyClass="hqb-window">
        {feed}
      </Fold>
    </div>
  )
}

export type HqPlusActivityLine = {
  id: string
  mark: string
  time: string
  text: string
  /** Where a click goes and its word, «chat ›»; null when it goes nowhere. */
  go: { word: string; open: () => void } | null
}

export function HqPlusActivityList({
  label,
  lines
}: {
  label: string
  lines: readonly HqPlusActivityLine[]
}): JSX.Element {
  return (
    <ol className="hqb-activity-list scrollbar-sleek" aria-label={label}>
      {lines.map(({ id, mark, time, text, go }) => (
        <li key={id}>
          <button
            type="button"
            className="hqb-activity-row"
            title={text}
            data-open={go ? 'true' : undefined}
            disabled={!go}
            onClick={() => go?.open()}
          >
            <span className="mk" aria-hidden="true">
              {mark}
            </span>
            <span className="tm">{time}</span>
            <span className="tx">{text}</span>
            {go ? (
              <span className="go" aria-hidden="true">
                {go.word}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ol>
  )
}

export type HqPlusFeedTab = 'inbox' | 'projects'

/** «Inbox 3 | Projects 5» over the feed. */
export function HqPlusFeedTabs({
  tab,
  counts,
  onTab
}: {
  tab: HqPlusFeedTab
  counts: Record<HqPlusFeedTab, number>
  onTab: (tab: HqPlusFeedTab) => void
}): JSX.Element {
  return (
    <div className="hqpi-tabs" role="tablist" aria-label="Feed">
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'inbox'}
        onClick={() => onTab('inbox')}
      >
        Inbox <span className="hqpc-n">{counts.inbox}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={tab === 'projects'}
        onClick={() => onTab('projects')}
      >
        Projects <span className="hqpc-n">{counts.projects}</span>
      </button>
    </div>
  )
}

export type HqPlusFeedDrawer = 'wait' | 'working' | 'today'

/** «We wait 2 · Working 3 · Done today 5»: each opens its list under the line. */
export function HqPlusFeedStrip({
  drawer,
  counts,
  onDrawer
}: {
  drawer: HqPlusFeedDrawer | null
  counts: Record<HqPlusFeedDrawer, number>
  onDrawer: (drawer: HqPlusFeedDrawer) => void
}): JSX.Element {
  return (
    <div className="hqpi-strip" role="group" aria-label="Around the queue">
      <button type="button" aria-expanded={drawer === 'wait'} onClick={() => onDrawer('wait')}>
        We wait <b>{counts.wait}</b>
      </button>
      <button
        type="button"
        aria-expanded={drawer === 'working'}
        onClick={() => onDrawer('working')}
      >
        Working <b>{counts.working}</b>
      </button>
      <button type="button" aria-expanded={drawer === 'today'} onClick={() => onDrawer('today')}>
        Done today <b>{counts.today}</b>
      </button>
    </div>
  )
}
