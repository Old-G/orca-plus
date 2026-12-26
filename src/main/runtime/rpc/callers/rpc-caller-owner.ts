// Custom build (HQ): the one check behind every HQ button that counts as the owner's own word.
import type { RpcContext } from '../core'
import { isPersonRpcCaller } from './rpc-caller-identity'
import { typedByOf } from './rpc-caller-typed-by'

/** Throws `refusal` unless the owner's window, phone or computer calls: not the CLI, a chat or a plugin, nor
 *  a paired device the host knows is signed in as someone else, nor one paired
 *  through a computer unless both accounts are known now and match. */
export function assertOwnerCaller(context: RpcContext, refusal: string): void {
  const typedBy = typedByOf(context)
  const someoneElses = typedBy?.by === 'device' && typedBy.own === false
  if (!isPersonRpcCaller(context) || someoneElses) {
    throw new Error(refusal)
  }
  if (context.pairedThroughComputer && !(typedBy?.by === 'device' && typedBy.own === true)) {
    throw new Error(
      `${refusal} This device was paired through another computer, and Orca can check whose it is only while both computers are online and signed in.`
    )
  }
}
