// Custom build (hq-phone-press): who asked for one send of a card. A phone may be unpaired before a chat
// takes the card; the send then goes only while another press for the very same thing still counts.
import { setSendCondition } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-condition'
import type { intakeTurns } from '../orca-plus/pulse/pulse-intake-turns'
import type { OwnerPress } from '../runtime/rpc/callers/rpc-caller-owner'

/** `what`: the project, lead and words asked for. */
export type SendPresses = { what: string; by: OwnerPress[] }
type Turns = Pick<ReturnType<typeof intakeTurns>, 'press' | 'pressed'>
type Phone = NonNullable<OwnerPress['phone']>

export const MAC_PRESS: OwnerPress = { holds: () => true }

export const stillPressed = ({ by }: SendPresses): boolean => {
  let unread: unknown
  for (const one of by) {
    try {
      if (one.holds()) {
        return true
      }
    } catch (error) {
      unread = error
    }
  }
  if (unread !== undefined) {
    throw unread
  }
  return false
}

export function joinPress(to: SendPresses | undefined, press: SendPresses | undefined): boolean {
  // Why only the same: one that asked for something else must not carry an unpaired phone's.
  if (!to || !press || to === press || to.what !== press.what) {
    return false
  }
  to.by.push(...press.by)
  return true
}

const onTheWay = new Map<string, SendPresses>()

/** What a restarted Orca+ needs to ask again; null: a press from the Mac counts for good. */
function saved({ what, by }: SendPresses): string | null {
  return by.some(({ phone, holds }) => !phone && holds())
    ? null
    : JSON.stringify({ what, phones: by.flatMap(({ phone }) => phone ?? []) })
}

/** The chat asks these as it takes the turn, which may wait in its queue for long. */
function guard(operation: string, presses: SendPresses): void {
  onTheWay.set(operation, presses)
  setSendCondition(operation, () => stillPressed(presses))
}

export function guardTurn(turns: Turns, operation: string, presses: SendPresses | undefined): void {
  if (presses) {
    turns.press(operation, saved(presses))
    guard(operation, presses)
  }
}

export function joinTurn(turns: Turns, operation: string, press: SendPresses | undefined): void {
  const presses = onTheWay.get(operation)
  if (presses && joinPress(presses, press)) {
    turns.press(operation, saved(presses))
  }
}

/** The turn is settled; whether nobody's press for it counts any more. */
export function releaseTurn(operation: string): boolean {
  const presses = onTheWay.get(operation)
  onTheWay.delete(operation)
  setSendCondition(operation, null)
  try {
    return !!presses && !stillPressed(presses)
  } catch {
    return false
  }
}

/** A restarted Orca+ may let a saved card out of a chat's queue before anybody asks about it.
 *  `paired` throws until the pairings are read. */
export function restoreTurns(turns: Turns, paired: (phone: Phone) => boolean): void {
  for (const { operation, press } of turns.pressed()) {
    const { what, phones }: { what: string; phones: Phone[] } = JSON.parse(press)
    guard(operation, {
      what,
      by: phones.map((phone) => ({ phone, holds: () => paired(phone) }))
    })
  }
}
