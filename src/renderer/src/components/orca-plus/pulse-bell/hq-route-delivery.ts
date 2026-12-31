// What the owner sees while a chat takes a card's message: neutral words, and red only for a refusal.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { resolveAgentSessionTabTitle } from '../../tab-bar/model/tab-bar-item-model'
import { hqCardStillWaits, hqInboxCardId } from '../hq-plus/hq-card-settling'

// Why: a chat that was asleep took 73 s to take its turn (22.12).
const DELIVERY_STEP_MS = 2_000
const DELIVERY_WAIT_MS = 10 * 60_000
// Why longer: an open chat that has the message takes it when its turn ends, and one message in seven waited
// over ten minutes for that (31.12). Past the first minute there is no hurry to hear of it.
const DELIVERY_BUSY_WAIT_MS = 60 * 60_000
const DELIVERY_SLOW_AFTER_MS = 60_000
const DELIVERY_SLOW_STEP_MS = 15_000
// Why: a spinner that turns for minutes reads as stuck; the owner sent the same message a second way.
const DELIVERY_SPIN_MS = 6_000
const DELIVERY_NOTE_MS = 7_000

/** The open chat's tab title, for naming the chat a card waits on. */
export function hqChatTitle(sessionId: string | undefined): string | null {
  if (!sessionId) {
    return null
  }
  const { unifiedTabsByWorktree, settings } = useAppStore.getState()
  const tab = Object.values(unifiedTabsByWorktree ?? {})
    .flat()
    .find((entry) => entry.contentType === 'agent-session' && entry.entityId === sessionId)
  return tab
    ? resolveAgentSessionTabTitle(tab, null, settings?.tabAutoGenerateTitle === true)
    : null
}

/** `recovered`: an earlier send of the same card was the one taken, maybe by another chat than the picked one. */
export type Sent = { sent: boolean; sessionId: string | null; recovered?: true }
export const NOT_SENT: Sent = { sent: false, sessionId: null }

/** What the closed card says about where the message went. */
export function hqSentNote(result: Sent, picked: string): string {
  if (!result.recovered) {
    return `Sent to ${picked}`
  }
  const title = hqChatTitle(result.sessionId ?? undefined)
  return title ? `Sent to «${title}»` : 'Delivery confirmed'
}

/** The same card sent twice at once: the first send goes on, the second says so. */
export function alreadySending(say?: (reason: string) => void): Sent {
  say?.(
    translate(
      'auto.hqRoute.alreadySending',
      'This card is already on its way to a chat — no second copy is sent.'
    )
  )
  return NOT_SENT
}

export function changedWhileDelivering(say?: (reason: string) => void): Sent {
  const reason = translate(
    'auto.hqRoute.changedWhileDelivering',
    'The card changed while the message was being delivered. Check it in Feed.'
  )
  toast.info(reason)
  say?.(reason)
  return NOT_SENT
}

export function intakeFailure(
  status: 'pending' | 'rejected' | 'remote' | 'routed',
  waitingFor?: string,
  /** Hears the reason too: the card that comes back carries it after the toast is gone. */
  say?: (reason: string) => void,
  why?: string
): Sent {
  if (status === 'pending') {
    const reason = translate(
      'auto.hqRoute.stillDelivering',
      '«{{name}}» has not taken the message yet. The card stays open; no second copy is sent.',
      { name: hqChatTitle(waitingFor) ?? translate('auto.hqRoute.theChat', 'The chat') }
    )
    toast.info(reason)
    say?.(reason)
    return NOT_SENT
  }
  if (status === 'routed') {
    const reason = translate(
      'auto.hqRoute.deliveryConfirmed',
      'The original chat confirmed delivery.'
    )
    toast.success(reason)
    say?.(reason)
    return NOT_SENT
  }
  const reason =
    why ??
    (status === 'remote'
      ? translate(
          'auto.hqRoute.remoteUnavailable',
          'New chats for these messages require a local workspace. Choose a local project in this room.'
        )
      : translate(
          'auto.hqRoute.firstTurnRejected',
          'The chat did not accept the message. The card is still open.'
        ))
  toast.error(reason)
  say?.(reason)
  return NOT_SENT
}

/** Where a message stands once the wait outlasts the spinner; `title` names the open chat that has it. */
function stillToTake(title: string | null): string {
  return title
    ? translate(
        'auto.hqRoute.stillToTake',
        '«{{name}}» has not taken the message yet, it may be busy. Orca+ keeps checking; no second copy is sent.',
        { name: title }
      )
    : translate(
        'auto.hqRoute.nobodyTook',
        'No chat has taken the message yet. Orca+ keeps checking; no second copy is sent.'
      )
}

/** Runs `ask` again while the chat has yet to take the turn; every repeat is a check, not a send. */
export async function untilTaken<T>(
  name: string,
  ask: (check: boolean) => Promise<T>,
  pending: (result: T) => boolean,
  {
    card,
    holder,
    stands = (last) => stillToTake(hqChatTitle(holder(last))),
    saying = translate('auto.hqRoute.delivering', 'Delivering to «{{name}}»', { name })
  }: {
    /** The inbox item whose card is off screen meanwhile. */
    card: string | undefined
    /** The chat that has the message, by main's last word. While it is open here the card stays off screen;
     *  without one the owner may have to act, so the card comes back as from any late answer. */
    holder: (result: T) => string | undefined
    /** What the last check knows of the delivery, never a promise. */
    stands?: (result: T) => string
    saying?: string
  }
): Promise<{ result: T; waited: boolean }> {
  let result = await ask(false)
  if (!pending(result)) {
    return { result, waited: false }
  }
  const started = Date.now()
  const passed = (): number => Date.now() - started
  const inOpenChat = (): boolean => hqChatTitle(holder(result)) !== null
  const id = toast.loading(saying)
  let spinning = true
  try {
    while (
      pending(result) &&
      passed() < (inOpenChat() ? DELIVERY_BUSY_WAIT_MS : DELIVERY_WAIT_MS)
    ) {
      if (card && inOpenChat()) {
        hqCardStillWaits(hqInboxCardId(card))
      }
      const step = passed() < DELIVERY_SLOW_AFTER_MS ? DELIVERY_STEP_MS : DELIVERY_SLOW_STEP_MS
      await new Promise((resolve) => setTimeout(resolve, step))
      result = await ask(true)
      if (spinning && pending(result) && passed() >= DELIVERY_SPIN_MS) {
        spinning = false
        // The same id: the spinner itself becomes a note that goes away; the checks go on unseen.
        toast.info(stands(result), { id, duration: DELIVERY_NOTE_MS })
      }
    }
    return { result, waited: true }
  } finally {
    toast.dismiss(id)
  }
}
