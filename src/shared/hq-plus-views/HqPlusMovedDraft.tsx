// Custom build (hq-plus-ui, DQ1): over a reply whose question changed under it; only its button lets the
// words go to what the chat asks now.
import type { JSX } from 'react'

export function HqPlusMovedDraft({
  note,
  adopt,
  onAdopt
}: {
  note: string
  adopt: string
  onAdopt: () => void
}): JSX.Element {
  return (
    <div className="hqp-moved" role="status">
      <p className="hqp-error">{note}</p>
      <button type="button" className="hqp-pill" onClick={onAdopt}>
        {adopt}
      </button>
    </div>
  )
}
