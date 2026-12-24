import { isSendRefusedOffline } from '../../../transport/rpc/phone-send-policy'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { structuredAgentSessionCreate } from './mobile-structured-create-operations'

type Create = typeof structuredAgentSessionCreate

export type StructuredCreateDelivery =
  | { kind: 'answered'; response: Awaited<ReturnType<Create['request']>>; replayed: boolean }
  /** Refused before it left: no chat was made. */
  | { kind: 'unsent' }
  /** The chat may exist. */
  | { kind: 'lost'; error: unknown }

/** Sends a create, replaying the same envelope once after a lost answer so it can't make a sibling. */
export async function sendStructuredCreate(
  client: RpcClient,
  params: Parameters<Create['request']>[1]
): Promise<StructuredCreateDelivery> {
  const options = { timeoutMs: 15_000, budgetSpansConnect: true }
  try {
    const response = await structuredAgentSessionCreate.request(client, params, options)
    return { kind: 'answered', response, replayed: false }
  } catch (error) {
    if (isSendRefusedOffline(error)) {
      return { kind: 'unsent' }
    }
  }
  try {
    const response = await structuredAgentSessionCreate.request(client, params, {
      ...options,
      // Waits for the link to learn what became of the first one.
      failWhenDisconnected: false
    })
    return { kind: 'answered', response, replayed: true }
  } catch (error) {
    // A second transport error cannot disprove the first attempt committed.
    return { kind: 'lost', error: isSendRefusedOffline(error) ? null : error }
  }
}
