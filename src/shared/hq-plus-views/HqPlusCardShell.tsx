// Custom build (hq-plus-card-shell): the one shell HQ+'s feed cards are drawn in, on the Mac and on the phone
// (owner, 31.10: one component per card, not five copies). The head (badges, who, the chat, the time, the
// source on the right), a folded line, the body, a row of buttons, the reply box, «✓ done», an error and
// «Collapse»; a card kind gives only its own parts, each side its own names, links and words.
import type { HTMLAttributes, JSX, MouseEvent, ReactNode } from 'react'
import type { HqPlusBadge } from '../hq-plus-kinds'

export type HqPlusCardButton = {
  id: string
  label: ReactNode
  hint?: string
  /** The card's first answer, filled; a ghost button is a quiet one (Not now, Got it, a link). */
  main?: boolean
  ghost?: boolean
  disabled?: boolean
  /** The pressed button of a slow action, so it shows that it works. */
  pending?: boolean
  /** Set on a button that stays pressed until the next press. */
  pressed?: boolean
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

export function HqPlusBadges({ badges }: { badges: readonly HqPlusBadge[] }): JSX.Element | null {
  if (badges.length === 0) {
    return null
  }
  return (
    <span className="hqp-badges">
      {badges.map((badge) => (
        <span key={badge.label} className="hqp-badge" data-tone={badge.tone}>
          {badge.label}
        </span>
      ))}
    </span>
  )
}

export function HqPlusCardButtons({
  buttons
}: {
  buttons: readonly HqPlusCardButton[]
}): JSX.Element | null {
  if (buttons.length === 0) {
    return null
  }
  return (
    <div className="hqp-opts">
      {buttons.map((button) => (
        <button
          key={button.id}
          type="button"
          className="hqp-opt"
          data-main={button.main ? 'true' : undefined}
          data-ghost={button.ghost ? 'true' : undefined}
          aria-busy={button.pending ? 'true' : undefined}
          aria-pressed={button.pressed}
          disabled={button.disabled}
          title={button.hint}
          onClick={(event) => {
            // Why: an answered card leaves on the click, and a double click would press the next one's.
            if (event.detail < 2) {
              button.onClick(event)
            }
          }}
        >
          {button.label}
        </button>
      ))}
    </div>
  )
}

/** One head for every card: badges, who and where, the chat's name, the time; the right end after. */
export function HqPlusCardHead({
  badges,
  lead,
  chat,
  when,
  extra,
  right
}: {
  badges: readonly HqPlusBadge[]
  /** Who or what the card is about: the project, the person, a note beside it. */
  lead: ReactNode
  /** The chat's name. */
  chat: ReactNode
  when: string
  /** After the time: the thread's address. */
  extra?: ReactNode
  /** The right end: the source, a state, ×, «Open». */
  right?: ReactNode
}): JSX.Element {
  return (
    <div className="hqp-row-h">
      <HqPlusBadges badges={badges} />
      {lead}
      {chat}
      <span className="hqp-tm">{when}</span>
      {extra}
      <span className="hqp-spacer" />
      {right}
    </div>
  )
}

/** A line that opens so is under way: no tick when done, no red when it came back as an error. */
export const HQ_PLUS_ON_ITS_WAY = '… '
const onItsWay = (line: string): boolean => line.startsWith('…')
const ticked = (done: string): string => (onItsWay(done) ? done : `✓ ${done}`)

/** A card folded to two lines: what it is about, and what became of it; a click opens it. */
export function HqPlusCardFold({
  line,
  done,
  onOpen
}: {
  line: ReactNode
  done: string | null
  onOpen: () => void
}): JSX.Element {
  return (
    <button type="button" className="hqp-cc" aria-expanded="false" onClick={onOpen}>
      <span className="l1">{line}</span>
      {done ? <span className="l2">{ticked(done)}</span> : null}
    </button>
  )
}

type ShellAttributes = Omit<HTMLAttributes<HTMLDivElement>, 'className'> &
  Record<`data-${string}`, string | undefined>

export type HqPlusCardShellProps = ShellAttributes & {
  className?: string
  /** The open card's parts sit in the padded column (hqp-cb); a chat's card is its own column. */
  padded?: boolean
  head: ReactNode
  /** Folded, the card is its head and this line, nothing else. */
  folded?: ReactNode
  children?: ReactNode
  /** What became of the card, as «✓ sent · 14:02». */
  done?: string | null
  buttons?: readonly HqPlusCardButton[]
  /** The reply box: an HqPlusComposer, or a thread's composer built on it. */
  composer?: ReactNode
  /** Buttons that stand under the reply box (Not now). */
  trailing?: readonly HqPlusCardButton[]
  error?: string | null
  /** The bottom line: an address on the left, «Collapse» and the right end's buttons. */
  footer?: { left?: ReactNode; onCollapse?: (() => void) | null; right?: ReactNode }
}

const NO_BUTTONS: readonly HqPlusCardButton[] = []

export function HqPlusCardShell({
  className = 'hqp-card',
  padded = true,
  head,
  folded,
  children,
  done,
  buttons = NO_BUTTONS,
  composer,
  trailing = NO_BUTTONS,
  error,
  footer,
  collapse,
  ...attributes
}: HqPlusCardShellProps & {
  /** The word «Collapse». */
  collapse: string
}): JSX.Element {
  if (folded) {
    return (
      <div className={className} {...attributes}>
        {head}
        {folded}
      </div>
    )
  }
  const parts = (
    <>
      {head}
      {children}
      {done ? <p className="hqp-done">{ticked(done)}</p> : null}
      <HqPlusCardButtons buttons={buttons} />
      {composer}
      <HqPlusCardButtons buttons={trailing} />
      {error ? <p className={onItsWay(error) ? 'hqp-note' : 'hqp-error'}>{error}</p> : null}
      {footer && (footer.left || footer.onCollapse || footer.right) ? (
        <div className="hqp-row-f">
          {footer.left}
          <span className="hqp-spacer" />
          {footer.onCollapse ? (
            <button type="button" className="hqp-pill" onClick={footer.onCollapse}>
              {collapse}
            </button>
          ) : null}
          {footer.right}
        </div>
      ) : null}
    </>
  )
  return (
    <div className={className} {...attributes}>
      {padded ? <div className="hqp-cb">{parts}</div> : parts}
    </div>
  )
}
