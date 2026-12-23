// Custom build (hq-promises, hq-remind, hq-reply-approve): bell lines that follow open waitings — the
// owner's promises due by tomorrow, people who have not answered for two working days, and answers
// waiting to be passed to their chat.
import { HQ_PROMISE_DUE_KIND, hqPromiseDueBellItems } from '../../shared/hq-promises'
import { HQ_REMIND_KIND, hqRemindBellItems } from '../../shared/hq-remind'
import {
  HQ_WAITING_REPLY_KIND,
  hqWaitingReplyBellItems,
  type HqWaitingReplyNote
} from '../../shared/hq-waiting-reply-bell'
import type { PulseBellInput } from '../../shared/pulse-bell'
import type { PulseWaiting } from '../../shared/pulse-types'

// Why: a promise turns «due by tomorrow», and a question «unanswered», with the clock.
const CHECK_MS = 30 * 60_000

export type HqWaitingBellsDeps = {
  listOpen: () => PulseWaiting[]
  /** Closed questions whose answer the owner has yet to decide (hq-held-answers). */
  listHeld?: () => PulseWaiting[]
  personName: (personId: string) => string | null
  sync: (kind: string, items: readonly PulseBellInput[]) => void
  onChanged: (listener: () => void) => void
  now: () => number
  /** Custom build (hq-plus-person-replies): what the routing rule says about each answer. */
  replyNote?: HqWaitingReplyNote
}

export function syncHqWaitingBells(deps: HqWaitingBellsDeps): void {
  const open = deps.listOpen()
  const now = deps.now()
  deps.sync(HQ_PROMISE_DUE_KIND, hqPromiseDueBellItems(open, deps.personName, now))
  deps.sync(HQ_REMIND_KIND, hqRemindBellItems(open, deps.personName, now))
  // Custom build (hq-reply-approve): answers wait here until the owner passes them on.
  const answers = [...open, ...(deps.listHeld?.() ?? [])]
  deps.sync(
    HQ_WAITING_REPLY_KIND,
    hqWaitingReplyBellItems(answers, deps.personName, deps.replyNote)
  )
}

export function startHqWaitingBells(deps: HqWaitingBellsDeps): void {
  const run = (): void => syncHqWaitingBells(deps)
  // Custom build (pulse-hot-indexes): one pass per burst of writes, after them. Run in the change event
  // itself, every write re-synced three bell kinds, and each sync that changed a line fired the event
  // again — a cascade that held the main thread.
  let soon: ReturnType<typeof setTimeout> | null = null
  deps.onChanged(() => {
    soon ??= setTimeout(() => {
      soon = null
      try {
        run()
      } catch (error) {
        // Why: the change event caught a follower's throw before; a timer must not let it escape.
        console.warn('[hq-waiting-bells] sync failed:', error)
      }
    }, 0)
    soon.unref?.()
  })
  setInterval(run, CHECK_MS).unref?.()
  run()
}
