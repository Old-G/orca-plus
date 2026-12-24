// Custom build (hq-plus-views): HQ+'s top line — its name, the rooms, the switch of layouts — as plain
// markup. The Mac and the phone page draw this same file.
import type { CSSProperties, JSX, ReactNode } from 'react'

export function HqPlusTopBar({
  lead,
  rooms,
  modes,
  badge,
  tail
}: {
  /** Before the name: the phone's menu. */
  lead?: ReactNode
  rooms: ReactNode
  /** Its HqPlusModeSwitch. */
  modes: ReactNode
  badge?: ReactNode
  tail: ReactNode
}): JSX.Element {
  return (
    <header className="hqp-top">
      {lead}
      <span className="hqp-brand">
        <span className="hqp-arc" aria-hidden="true">
          <i />
        </span>
        HQ+
      </span>
      {rooms}
      {modes}
      {badge}
      <span className="hqp-spacer" />
      {tail}
    </header>
  )
}

export function hqPlusRoomStyle(
  color: string | null
): (CSSProperties & Record<'--hqp-room', string>) | undefined {
  return color ? { '--hqp-room': color } : undefined
}

export function HqPlusRoomTab({
  name,
  label,
  count,
  active,
  onPick,
  onEdit
}: {
  name: string
  /** Said instead of the text, without the count. */
  label?: string
  count: number
  active: boolean
  onPick: () => void
  /** A right click, where there is one. */
  onEdit?: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className="hqp-room"
      aria-label={label}
      aria-pressed={active}
      onClick={onPick}
      onContextMenu={
        onEdit &&
        ((event) => {
          event.preventDefault()
          onEdit()
        })
      }
    >
      <i aria-hidden="true" />
      {name}
      {count ? <em>{count}</em> : null}
    </button>
  )
}

export function HqPlusModeSwitch<Mode extends string>({
  modes,
  active,
  label,
  onMode
}: {
  modes: readonly { id: Mode; label: string; tip?: string }[]
  active: Mode
  label: string
  onMode: (mode: Mode) => void
}): JSX.Element {
  return (
    <div className="hqm-seg hqm-layout" role="group" aria-label={label}>
      {modes.map((mode) => (
        <button
          key={mode.id}
          type="button"
          aria-pressed={active === mode.id}
          title={mode.tip}
          onClick={() => onMode(mode.id)}
        >
          {mode.label}
        </button>
      ))}
    </div>
  )
}
