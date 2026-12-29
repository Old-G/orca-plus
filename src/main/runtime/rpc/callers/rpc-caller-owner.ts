// Custom build (HQ): the one check behind every HQ button that counts as the owner's own word.
import type { RpcContext } from '../core'
import { isPersonRpcCaller } from './rpc-caller-identity'

/** An owner's press: `phone` names the phone it came from, `holds` is asked again at the moment it runs. */
export type OwnerPress = {
  phone?: { deviceId: string; pairedAt: number }
  holds: () => boolean
}

/** Throws `refusal` unless this Mac's own window or a phone paired by this Mac's own code calls. A paired
 *  computer, and a phone behind one, only says whose it is and this host has not checked that sign-in, so the
 *  account names who wrote (typedByOf) and never opens these. */
export function assertOwnerCaller(context: RpcContext, refusal: string): OwnerPress {
  if (!isPersonRpcCaller(context)) {
    throw new Error(refusal)
  }
  const ownPhone = context.clientKind === 'mobile' && context.pairedThroughComputer === false
  if (context.caller?.kind !== 'desktop' && !ownPhone) {
    throw new Error(
      `${refusal} Orca cannot check whose device this is: use the Mac itself or a phone paired with its own code.`
    )
  }
  if (!ownPhone) {
    return { holds: () => true }
  }
  const phone = context.pressedPhone
  return phone
    ? {
        phone: { deviceId: phone.deviceId, pairedAt: phone.pairedAt },
        holds: phone.stillPaired
      }
    : { holds: () => false }
}

/** For what a phone's press runs in the Mac's window. */
export function assertOwnerPress(context: RpcContext): OwnerPress {
  return assertOwnerCaller(
    context,
    'Only the owner presses this, from HQ+ on the Mac or the phone.'
  )
}
