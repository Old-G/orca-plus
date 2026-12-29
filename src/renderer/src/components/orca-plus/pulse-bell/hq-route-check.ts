import { toast } from 'sonner'
import type { HqIntakeSelection } from '../../../../../shared/hq-slack-intake'
import { translate } from '@/i18n/i18n'
import { intakeFailure, NOT_SENT, type Sent } from './hq-route-delivery'
import type { HqSendResult } from './hq-route-send'

/** Where the card's earlier send stands. Only asks: no chat is picked and nothing is sent. */
export async function checkHqRouteDelivery(chosen: HqIntakeSelection): Promise<Sent> {
  // Why the words: main wants a chat and a text, and reads neither on a check.
  const result: HqSendResult = await window.api.pulseBell.sendToChat('check', 'check', {
    ...chosen,
    check: true
  })
  if (result.ok) {
    return result.deliveredTo
      ? { sent: true, sessionId: result.deliveredTo, recovered: true }
      : NOT_SENT
  }
  if (result.intakeStatus) {
    return intakeFailure(result.intakeStatus, result.waitingFor, undefined, result.why)
  }
  toast.info(
    translate(
      'auto.hqRoute.changedWhileDelivering',
      'The card changed while the message was being delivered. Check it in Feed.'
    )
  )
  return NOT_SENT
}
