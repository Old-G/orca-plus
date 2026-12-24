// Custom build (owner-asks, F1 25.12): «Your questions» over the Board's tree, as plain markup. The Mac and
// the phone page draw this same file: data, words and handlers come in, nothing is read here.
import type { CSSProperties, JSX, ReactNode } from 'react'
import { HqPlusStatusChip, type HqPlusRowChip, type HqPlusRowTile } from './HqPlusBoardRow'

/** Lines still waiting or unread shown before «Show all»; read ones between them do not count. */
export const HQ_PLUS_ASKS_FIRST = 7

export function HqPlusAskRow({
  name,
  tile,
  chip,
  question,
  more,
  age,
  title,
  read,
  ready,
  picked,
  onOpen
}: {
  name: string
  tile: HqPlusRowTile | null
  chip: HqPlusRowChip
  question: string
  /** «+2»: his other messages in this chat still waiting or unread. */
  more: string | null
  age: string
  title: string
  read: boolean
  ready: boolean
  picked: boolean
  onOpen: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className="hqa-row"
      style={tile?.color ? ({ '--hqp-room': tile.color } as CSSProperties) : undefined}
      data-read={read || undefined}
      data-answer={ready || undefined}
      aria-current={picked ? 'true' : undefined}
      title={title}
      onClick={onOpen}
    >
      <span className="hqp-tile hqw-tile" aria-hidden="true">
        {tile?.letters ?? ''}
      </span>
      <span className="hqa-text">
        <span className="hqa-name">{name}</span>
        <span className="hqa-q">{question}</span>
      </span>
      {more ? <span className="hqp-pc-kids">{more}</span> : <span />}
      <HqPlusStatusChip chip={chip} idle="" />
      <span className="hqw-age">{age}</span>
    </button>
  )
}

export function HqPlusAskStripView({
  label,
  summary,
  actions,
  children
}: {
  label: string
  summary: string
  actions: ReactNode
  children: ReactNode
}): JSX.Element {
  return (
    <section className="hqw-run hqa" aria-label={label}>
      <header className="hqa-h">
        <span className="hqw-rk">{label}</span>
        <span className="hqa-sum">{summary}</span>
        {actions}
      </header>
      {children}
    </section>
  )
}

/** «▸ Read today · 5» with its lines. */
export function HqPlusAskFold({
  label,
  open,
  onToggle,
  children
}: {
  label: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}): JSX.Element {
  return (
    <>
      <button type="button" className="hqp-idle-h hqa-fold" aria-expanded={open} onClick={onToggle}>
        <span className="hqp-caret" data-open={open} aria-hidden="true">
          ▸
        </span>
        {label}
      </button>
      {open ? children : null}
    </>
  )
}
