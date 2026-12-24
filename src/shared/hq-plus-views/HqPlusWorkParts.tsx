// Custom build (hq-plus-views): what Work draws beside the rows it shares with the Board — «Needs you», the
// table's heads, the day's closed chats — as plain markup. The Mac and the phone page draw this same file:
// data, words and handlers come in, nothing is read here.
import type { JSX, ReactNode } from 'react'
import { HqPlusProjectChip, HqPlusStatusChip, type HqPlusRowChip } from './HqPlusBoardRow'

/** A day closes 80+ chats; the rest wait behind «Show all». */
export const HQ_PLUS_CLOSED_FIRST = 20

export function HqPlusNeeds({
  label,
  children
}: {
  label: string
  children: ReactNode
}): JSX.Element {
  return (
    <section className="hqw-needs">
      <div className="hqw-needs-h">{label}</div>
      <div className="hqw-needs-list">{children}</div>
    </section>
  )
}

export function HqPlusNeedCard({
  project,
  color,
  task,
  text,
  openWord,
  picked,
  onOpen
}: {
  project: string
  color: string | null
  task: string
  text: string
  openWord: string
  picked?: boolean
  onOpen: () => void
}): JSX.Element {
  return (
    <div className="hqw-need" aria-current={picked ? 'true' : undefined}>
      <span className="hqw-need-m">
        <span style={{ color: color ?? undefined }}>{project}</span>
        {' · '}
        {task}
      </span>
      <span className="hqw-need-t">{text}</span>
      <button type="button" className="hqw-open" onClick={onOpen}>
        {openWord}
      </button>
    </div>
  )
}

export type HqPlusWorkHeadWords = Record<
  'chat' | 'project' | 'status' | 'last' | 'mr' | 'age',
  string
>

export function HqPlusWorkHeads({ words }: { words: HqPlusWorkHeadWords }): JSX.Element {
  return (
    <div className="hqw-tr hqw-hd" aria-hidden="true">
      <span>{words.chat}</span>
      <span>{words.project}</span>
      <span>{words.status}</span>
      <span>{words.last}</span>
      <span>{words.mr}</span>
      <span className="hqw-age">{words.age}</span>
    </div>
  )
}

export function HqPlusClosedRow({
  name,
  draft,
  project,
  color,
  age,
  title,
  onOpen
}: {
  name: string
  /** A closed chat keeps its unsent words; null when it has none. */
  draft: HqPlusRowChip | null
  project: string | null
  color: string | null
  age: string
  title: string
  onOpen: () => void
}): JSX.Element {
  return (
    <button type="button" className="hqw-closed-row" title={title} onClick={onOpen}>
      <span className="hqw-tt">
        {name}
        {draft ? (
          <>
            {' '}
            <HqPlusStatusChip chip={draft} idle="" />
          </>
        ) : null}
      </span>
      {project ? <HqPlusProjectChip name={project} color={color} /> : <span />}
      <span className="hqw-age">{age}</span>
    </button>
  )
}

/** The closed chats, the first of them until «Show all». */
export function HqPlusClosedRows<T>({
  chats,
  all,
  showAllWord,
  onShowAll,
  row
}: {
  chats: readonly T[]
  all: boolean
  showAllWord: string
  onShowAll: () => void
  row: (chat: T) => JSX.Element
}): JSX.Element {
  const shown = all ? chats : chats.slice(0, HQ_PLUS_CLOSED_FIRST)
  return (
    <div className="hqw-closed">
      {shown.map(row)}
      {shown.length < chats.length ? (
        <button type="button" className="hqp-link hqw-closed-all" onClick={onShowAll}>
          {showAllWord}
        </button>
      ) : null}
    </div>
  )
}
