// Custom build (hq-phone-press): who asked for one send of a card. A phone may be unpaired before a chat
// takes the card; the send then goes only while another press for the very same thing still counts.
import { setSendCondition } from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-condition'

/** `what`: the project, lead and words asked for. */
export type SendPresses = { what: string; holds: (() => boolean)[] }

export const stillPressed = ({ holds }: SendPresses): boolean => holds.some((one) => one())

export function joinPress(to: SendPresses | undefined, press: SendPresses | undefined): void {
  // Why only the same: one that asked for something else must not carry an unpaired phone's.
  if (to && press && to !== press && to.what === press.what) {
    to.holds.push(...press.holds)
  }
}

// In memory: a restarted Orca+ no longer knows whose press a queued turn was.
const onTheWay = new Map<string, SendPresses>()

/** The chat asks these as it takes the turn, which may wait in its queue for long. */
export function guardTurn(operation: string, presses: SendPresses | undefined): void {
  if (presses) {
    onTheWay.set(operation, presses)
    setSendCondition(operation, () => stillPressed(presses))
  }
}

export const joinTurn = (operation: string, press: SendPresses | undefined): void =>
  joinPress(onTheWay.get(operation), press)

/** The turn is settled; whether nobody's press for it counts any more. */
export function releaseTurn(operation: string): boolean {
  const presses = onTheWay.get(operation)
  onTheWay.delete(operation)
  setSendCondition(operation, null)
  return !!presses && !stillPressed(presses)
}
