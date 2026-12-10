// Custom build (HX T2c, owner 10.12): «Always for this (30 days)» on an approval card — ticked with
// Approve, the same action to the same addressee goes on without a card. Shown only when main names the
// addressee (a name, not an id) and the call is a plain message; Edit, a move or Reject never keep it.
import type { OutgoingApprovalOptions } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import { Checkbox } from '@/components/ui/checkbox'
import { translate } from '@/i18n/i18n'

export function OutgoingApprovalAlways({
  always,
  checked,
  busy,
  onChange
}: {
  always: OutgoingApprovalOptions['always']
  checked: boolean
  busy: boolean
  onChange: (next: boolean) => void
}): React.JSX.Element | null {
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
        aria-label={translate('auto.outgoingApproval.always', 'Always for this (30 days)')}
      />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">
        {translate(
          'auto.outgoingApproval.alwaysTo',
          'Always for this (30 days) · {{name}} — Approve sends the next ones without a card',
          { name: always.targetName }
        )}
      </span>
    </label>
  )
}
