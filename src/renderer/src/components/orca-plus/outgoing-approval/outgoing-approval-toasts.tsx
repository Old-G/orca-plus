// Custom build (approval-toast): every held outgoing call pops bottom-right with its decision and
// stays until it is decided — here, in the bell, or anywhere else — because its agent waits on it.
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { OutgoingApprovalToast } from './OutgoingApprovalCard'
import { hqInboxCardId, isHqCardSettling, onHqCardSettling } from '../hq-plus/hq-card-settling'
import { comebackToastIds, showMeasuredCustomToast } from '../measured-custom-toast'

const popups = comebackToastIds('outgoing-approval-toast')

let last: { items: readonly PulseInboxItem[]; shown: Set<string> } | null = null
let watching = false

/** Pops the held calls not shown yet and closes the ones decided since; `shown` is the caller's
 *  memory of what is up. Calls held at launch pop too: their agents are already waiting. */
export function syncOutgoingApprovalToasts(
  items: readonly PulseInboxItem[],
  shown: Set<string>
): void {
  last = { items, shown }
  if (!watching) {
    watching = true
    // Custom build (hq-plus-instant): the popup leaves on the click and comes back on a refusal.
    onHqCardSettling(() => last && syncOutgoingApprovalToasts(last.items, last.shown))
  }
  const held = items.filter(
    (item) => item.kind === OUTGOING_APPROVAL_BELL_KIND && !isHqCardSettling(hqInboxCardId(item.id))
  )
  const open = new Set(held.map((item) => item.id))
  for (const id of shown) {
    if (!open.has(id)) {
      popups.dismiss(id)
      shown.delete(id)
    }
  }
  for (const item of held) {
    if (shown.has(item.id)) {
      continue
    }
    shown.add(item.id)
    showMeasuredCustomToast(() => <OutgoingApprovalToast item={item} />, {
      id: popups.id(item.id),
      duration: Number.POSITIVE_INFINITY,
      unstyled: true,
      // Why: sonner measures a toast while it sits scaled down in the stack and pins that height
      // when the stack opens on hover, so a tall card slid down past the window (owner, 18.10).
      className: 'data-[expanded=true]:h-auto!',
      dismissible: false,
      closeButton: false
    })
  }
}
