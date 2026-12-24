// Custom build (HX T2c, owner 10.12): «Always for this (30 days)» on an approval card — ticked with
// Approve, the same action to the same addressee goes on without a card. Shown only when main names the
// addressee (a name, not an id) and the call is a plain message; Edit, a move or Reject never keep it.
import type { JSX } from 'react'
import type { OutgoingApprovalOptions } from '../outgoing-approval/outgoing-approval-options'
import type { HqPlusApproveControls, HqPlusApproveWords } from './hq-plus-approve-controls'

export function HqPlusApproveAlways({
  always,
  checked,
  busy,
  words,
  Checkbox,
  onChange
}: {
  always: OutgoingApprovalOptions['always']
  checked: boolean
  busy: boolean
  words: HqPlusApproveWords
  Checkbox: HqPlusApproveControls['Checkbox']
  onChange: (next: boolean) => void
}): JSX.Element | null {
  if (!always) {
    return null
  }
  return (
    <label
      className="flex items-start gap-1.5 text-xs text-muted-foreground"
      data-approval-always="true"
    >
      <Checkbox
        checked={checked}
        disabled={busy}
        onCheckedChange={(next) => onChange(next === true)}
        className="mt-px"
        aria-label={words.always}
      />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">
        {words.alwaysTo(always.targetName)}
      </span>
    </label>
  )
}
