// Custom build (HQ): the one check behind every HQ button that counts as the owner's own word.
import type { RpcContext } from '../core'
import { isPersonRpcCaller } from './rpc-caller-identity'
import { typedByOf } from './rpc-caller-typed-by'

/** Throws `refusal` unless the owner's window, phone or computer calls: not the CLI, a chat or a plugin, nor
 *  a paired device the host knows is signed in as someone else. */
export function assertOwnerCaller(context: RpcContext, refusal: string): void {
  const typedBy = typedByOf(context)
  const someoneElses = typedBy?.by === 'device' && typedBy.own === false
  if (!isPersonRpcCaller(context) || someoneElses) {
    throw new Error(refusal)
  }
}
