// Custom build (hq-plus-views): a chat's row on HQ+'s Board and in Work, as plain markup. The Mac and the
// phone page draw this same file: data, words and handlers come in, nothing is read here.
import type { CSSProperties, JSX, ReactNode } from 'react'

export type HqPlusRowChip = { label: string; tone: string; title?: string }
export type HqPlusRowTile = { letters: string; color: string | null }

export function HqPlusStatusChip({
  chip,
  idle
}: {
  chip: HqPlusRowChip | null
  idle: string
}): JSX.Element {
  return chip ? (
    <span className="hqp-badge" data-tone={chip.tone} title={chip.title}>
      {chip.label}
    </span>
  ) : (
    <span className="hqw-faint">{idle}</span>
  )
}

export function HqPlusProjectChip({
  name,
  color
}: {
  name: string
  color: string | null
}): JSX.Element {
  return (
    <span className="hqw-chip" style={color ? { color } : undefined} title={name}>
      {name}
    </span>
  )
}

export type HqPlusRowProps = {
  name: string
  project: string
  projectColor: string | null
  /** Null in Work: its rows have no tile and no project under the name. */
  tile: HqPlusRowTile | null
  depth: number
  /** How many chats this one started. */
  childCount: number
  chip: HqPlusRowChip | null
  /** The word for no chip. */
  idle: string
  last: string
  mr: string | null
  age: string
  title?: string
  lead?: boolean
  urgent?: string | boolean | null
  you?: boolean
  live?: boolean
  picked?: boolean
  /** An answer to his own message here he has not read. */
  answer?: boolean
  onOpen: () => void
}

/** The row itself: a button. */
export function HqPlusRow({
  name,
  project,
  projectColor,
  tile,
  depth,
  childCount,
  chip,
  idle,
  last,
  mr,
  age,
  title,
  lead,
  urgent,
  you,
  live,
  picked,
  answer,
  onOpen
}: HqPlusRowProps): JSX.Element {
  return (
    <button
      type="button"
      className="hqw-tr"
      data-lead={lead || undefined}
      data-urgent={urgent || undefined}
      data-you={you ? 'true' : undefined}
      data-live={live ? 'true' : undefined}
      data-answer={answer || undefined}
      aria-current={picked ? 'true' : undefined}
      title={title}
      // The Feed's tile reads the project's colour from the same --hqp-room.
      style={tile?.color ? ({ '--hqp-room': tile.color } as CSSProperties) : undefined}
      data-tinted={tile?.color ? 'true' : undefined}
      onClick={onOpen}
    >
      <span className="hqw-nm" style={{ '--hqw-depth': depth } as CSSProperties}>
        {depth > 0 ? (
          <span className="hqw-hook" aria-hidden="true">
            ↳
          </span>
        ) : null}
        {tile ? (
          <span className="hqp-tile hqw-tile" aria-hidden="true">
            {tile.letters}
          </span>
        ) : null}
        {tile ? (
          // T5g (owner 26.11): the tile's two letters do not say which project — its name sits under the chat's.
          <span className="hqw-nt">
            <span className="hqw-tt">{name}</span>
            <span className="hqw-proj">{project}</span>
          </span>
        ) : (
          <span className="hqw-tt">{name}</span>
        )}
        {childCount > 0 ? <span className="hqp-pc-kids">{childCount}</span> : null}
      </span>
      <span>
        <HqPlusProjectChip name={project} color={projectColor} />
      </span>
      <span>
        <HqPlusStatusChip chip={chip} idle={idle} />
      </span>
      <span className="hqw-last">{last}</span>
      <span className="hqw-mr">{mr ?? ''}</span>
      <span className="hqw-age">{age}</span>
    </button>
  )
}

/** What a chat waits for: on a person it folds open to say what, otherwise one line. */
export type HqPlusRowWait = { label: string; text: string; folds: boolean }

/** The Board's row: the button, the buttons beside it and the wait under it. */
export function HqPlusBoardRow({
  row,
  actions,
  wait,
  outline
}: {
  row: HqPlusRowProps & { tile: HqPlusRowTile }
  /** The + and × buttons: beside the row, as a button cannot hold them. */
  actions?: ReactNode
  wait: HqPlusRowWait | null
  /** Custom build (owner-asks): his question here waits, or its answer is unread. */
  outline?: 'answer' | 'waiting' | null
}): JSX.Element {
  return (
    <>
      <div
        className="hqw-row"
        data-ask={outline ?? undefined}
        style={row.tile.color ? ({ '--hqp-room': row.tile.color } as CSSProperties) : undefined}
      >
        <HqPlusRow {...row} />
        {actions}
      </div>
      {wait ? (
        wait.folds ? (
          <details className="hqw-wait">
            <summary>{wait.label}</summary>
            <div>{wait.text}</div>
          </details>
        ) : (
          <div className="hqw-wait hqw-wait-line" title={wait.text}>
            {[wait.label, wait.text].filter(Boolean).join(' · ')}
          </div>
        )
      ) : null}
    </>
  )
}
