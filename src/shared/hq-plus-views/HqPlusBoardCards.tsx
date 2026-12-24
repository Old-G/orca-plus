// Custom build (hq-plus-views): the Board's cards around its rows — a project, a lead's block with its fold,
// the chats without a lead — as plain markup. The Mac and the phone page draw this same file: data, words
// and handlers come in, nothing is read here.
import type { JSX, ReactNode } from 'react'

/** What stays on top while the tree scrolls: the search and the buttons beside it, then the pinned rows. */
export function HqPlusBoardPin({
  bar,
  children
}: {
  bar: ReactNode
  children?: ReactNode
}): JSX.Element {
  return (
    <div className="hqw-pin">
      {bar ? <div className="hqw-bar">{bar}</div> : null}
      {children}
    </div>
  )
}

export function HqPlusProjectCard({
  name,
  slug,
  projectWord,
  active,
  onOpen,
  actions,
  children
}: {
  name: string
  slug: string
  /** Stands in for a slug that only repeats the name. */
  projectWord: string
  active: boolean
  /** Its only lead; absent when there is none, or more than one. */
  onOpen?: () => void
  actions?: ReactNode
  children: ReactNode
}): JSX.Element {
  const heading = (
    <>
      <span className="hqw-slug">{slug === name ? projectWord : slug}</span>
      <strong>{name}</strong>
    </>
  )
  return (
    <section className="hqw-run hqw-project" data-active={active}>
      <header className="hqw-project-h">
        {onOpen ? (
          <button type="button" className="hqw-identity" onClick={onOpen}>
            {heading}
          </button>
        ) : (
          <div className="hqw-identity">{heading}</div>
        )}
        {actions}
      </header>
      {children}
    </section>
  )
}

export function HqPlusRunTitle({
  kind,
  title,
  projects,
  hint,
  onOpen
}: {
  /** «LEAD» or «Chat». */
  kind: string
  title: string | undefined
  /** In Work: the projects its chats sit in, and the tooltip that names them all. */
  projects?: string
  hint?: string
  onOpen: () => void
}): JSX.Element {
  return (
    <button type="button" className="hqw-run-open" title={hint} onClick={onOpen}>
      <span className="hqw-rk">{kind}</span>
      <span className="hqw-rt">{title}</span>
      {projects === undefined ? null : <span className="hqw-projects">{projects}</span>}
    </button>
  )
}

export type HqPlusRunFold = {
  expanded: boolean
  /** «+2 new»: chats started since the owner folded it. */
  fresh: string | null
  onToggle: () => void
}

export function HqPlusRunHead({
  title,
  summary,
  fold,
  actions
}: {
  /** Its HqPlusRunTitle. */
  title: ReactNode
  summary: string
  /** Null when nothing under the lead may be hidden. */
  fold: HqPlusRunFold | null
  actions?: ReactNode
}): JSX.Element {
  return (
    <header className="hqw-run-h">
      {title}
      {fold ? (
        <button
          type="button"
          className="hqw-rs"
          aria-expanded={fold.expanded}
          onClick={fold.onToggle}
        >
          <Caret open={fold.expanded} />
          {summary}
          {fold.fresh ? <span className="hqw-fresh">{fold.fresh}</span> : null}
        </button>
      ) : (
        <span className="hqw-rs">{summary}</span>
      )}
      {actions}
    </header>
  )
}

/** The chats without a lead. */
export function HqPlusLooseCard({
  label,
  summary,
  actions,
  children
}: {
  label: string
  summary: string
  actions?: ReactNode
  children: ReactNode
}): JSX.Element {
  return (
    <section className="hqw-run hqw-loose">
      <header className="hqw-run-h">
        <span className="hqw-rk">{label}</span>
        <span className="hqw-rs">{summary}</span>
        {actions}
      </header>
      <div className="hqw-table">{children}</div>
    </section>
  )
}

/** «▸ Other projects · 5». */
export function HqPlusOtherProjects({
  label,
  expanded,
  onToggle
}: {
  label: string
  expanded: boolean
  onToggle: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className="hqp-idle-h hqw-closed-h"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      <Caret open={expanded} />
      {label}
    </button>
  )
}

function Caret({ open }: { open: boolean }): JSX.Element {
  return (
    <span className="hqp-caret" data-open={open} aria-hidden="true">
      ▸
    </span>
  )
}
