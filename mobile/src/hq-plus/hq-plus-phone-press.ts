// Custom build (hq-phone-press): a card's button that needs the Mac's window, pressed on the phone.
import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import { hqCardPressOnDesktop } from '../hq/hq-operations'
import { errorText } from '../hq/use-mobile-hq-poll'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import {
  DESKTOP_PRESS_TIMEOUT_MS,
  pressFailure,
  type HqPlusPhoneResult
} from './hq-plus-phone-actions'

const OLD_MAC = 'Nothing was done. Update Orca+ on the Mac to press this from the phone.'

/** ok means it was done there. */
export async function pressHqPlusPhoneCard(
  client: RpcClient,
  press: RpcSendParams<'hqProjects.pressCardOnDesktop'>
): Promise<HqPlusPhoneResult> {
  try {
    const reply = await runRpcOperation(client, hqCardPressOnDesktop, press, {
      failWhenDisconnected: true,
      timeoutMs: DESKTOP_PRESS_TIMEOUT_MS
    })
    return reply.ok ? { ok: true } : { ok: false, message: reply.error }
  } catch (error) {
    const said = errorText(error)
    // Why the text: a refusal reaches here as «code: message».
    const oldMac = isMobileMethodUnavailableError(said.split(':')[0], said)
    return { ok: false, message: oldMac ? OLD_MAC : pressFailure(error) }
  }
}
