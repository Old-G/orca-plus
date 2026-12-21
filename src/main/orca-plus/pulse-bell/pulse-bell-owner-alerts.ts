// Custom build (quiet-notifications): bell cards that need the owner raise one banner and push from main,
// since HQ+ feed mode shows them as silent cards.
import { OUTGOING_APPROVAL_BELL_KIND } from '../../../shared/outgoing-approval/outgoing-approval-bell'
import { HQ_WAITING_REPLY_KIND } from '../../../shared/hq-waiting-reply-bell'
import { PULSE_BELL_KIND } from '../../../shared/pulse-bell'
import type { PulseInboxItem } from '../../../shared/pulse-types'

export const OWNER_ALERT_KINDS: readonly string[] = [
  OUTGOING_APPROVAL_BELL_KIND,
  HQ_WAITING_REPLY_KIND,
  PULSE_BELL_KIND.claudeLimit,
  PULSE_BELL_KIND.claudeChatLimit,
  PULSE_BELL_KIND.claudeAuthStop,
  PULSE_BELL_KIND.claudeConnectorGap
]

const APPROVAL_WAVE_MS = 2 * 60_000
const SETTLE_MS = 200

export type OwnerAlertDeps = {
  startedAt: number
  /** Open items of OWNER_ALERT_KINDS created at or after `since`. */
  listOpen: (since: number) => PulseInboxItem[]
  notify: (notice: { id: string; title: string; body: string }) => void
  /** True while banners are held back (quiet hours). */
  isQuiet: () => boolean
  now: () => number
}

/** Call on every inbox write; announces each new item once, approvals one banner per wave. */
export function createOwnerAlerts(deps: OwnerAlertDeps): () => void {
  // Why: a card rewritten in place keeps its id but gets a newer createdAt, which is news again.
  const seen = new Map<string, number>()
  let lastApprovalAt = -Infinity
  let timer: ReturnType<typeof setTimeout> | null = null
  let wake: ReturnType<typeof setTimeout> | null = null

  const pass = (): void => {
    timer = null
    const open = deps.listOpen(deps.startedAt)
    const fresh = open.filter((item) => (seen.get(item.id) ?? -Infinity) < item.createdAt)
    if (fresh.length === 0) {
      return
    }
    if (deps.isQuiet()) {
      // Why (Codex 22.12): held items stay unseen and are rechecked each hour, so they banner once
      // quiet hours end even with no new inbox write.
      wake ??= setTimeout(() => {
        wake = null
        schedule()
      }, msToNextHour(deps.now()))
      return
    }
    for (const item of fresh) {
      seen.set(item.id, item.createdAt)
    }
    const approvals = open.filter((item) => item.kind === OUTGOING_APPROVAL_BELL_KIND)
    const freshApprovals = fresh.filter((item) => item.kind === OUTGOING_APPROVAL_BELL_KIND)
    if (freshApprovals.length > 0 && deps.now() - lastApprovalAt >= APPROVAL_WAVE_MS) {
      lastApprovalAt = deps.now()
      deps.notify({
        id: 'owner-alert:approval',
        title: 'Approve',
        body:
          approvals.length > 1
            ? `${approvals.length} actions wait for Approve`
            : (freshApprovals[0]?.title ?? 'An action waits for Approve')
      })
    }
    for (const item of fresh.filter((i) => i.kind !== OUTGOING_APPROVAL_BELL_KIND)) {
      deps.notify({ id: `owner-alert:${item.id}`, title: item.title, body: item.body ?? '' })
    }
  }

  // Why: items already open at start are not news, so the first pass only records them.
  const first = deps.listOpen(deps.startedAt)
  for (const item of first) {
    seen.set(item.id, item.createdAt)
  }
  const schedule = (): void => {
    timer ??= setTimeout(() => {
      try {
        pass()
      } catch (error) {
        console.warn('[pulse-bell] owner alert failed:', error)
      }
    }, SETTLE_MS)
  }
  return schedule
}

/** Quiet hours change on the hour. */
function msToNextHour(now: number): number {
  const next = new Date(now)
  next.setHours(next.getHours() + 1, 0, 0, 0)
  return Math.max(1000, next.getTime() - now)
}
