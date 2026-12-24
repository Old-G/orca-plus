import { createStableLogicalRpcClient } from '../transport/connection/stable-logical-rpc-client'
import type { ConnectionState } from '../transport/connection/connection-state'
import { RpcClientRequestTracker } from '../transport/rpc/rpc-client-request-tracker'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** The app's own request path over a link the test takes down and brings back. */
export function createOfflineRpcClient(answer?: (method: string) => unknown): {
  client: RpcClient
  /** What reached the computer. */
  sent: { method: string; params: unknown }[]
  reconnect: () => void
  /** The link goes; a request already sent never hears back. */
  drop: () => void
} {
  let state: ConnectionState = 'reconnecting'
  let link = Promise.withResolvers<void>()
  let lastId = 0
  const sent: { method: string; params: unknown }[] = []
  const listeners = new Set<(next: ConnectionState) => void>()
  const move = (next: ConnectionState): void => {
    state = next
    listeners.forEach((listener) => listener(next))
  }
  const tracker = new RpcClientRequestTracker({
    nextId: () => String((lastId += 1)),
    getState: () => state,
    waitForConnected: (timeoutMs) =>
      timeoutMs === undefined
        ? link.promise
        : Promise.race([
            link.promise,
            new Promise<void>((_, reject) =>
              setTimeout(() => reject(new Error('Connection timed out')), timeoutMs)
            )
          ]),
    sendFrame: (frame) => {
      sent.push({ method: frame.method, params: frame.params })
      if (answer) {
        queueMicrotask(() =>
          tracker.resolve({
            id: frame.id,
            ok: true,
            result: answer(frame.method),
            _meta: { runtimeId: 'runtime-1' }
          })
        )
      }
      return true
    }
  })
  const session = {
    sendRequest: tracker.sendRequest.bind(tracker),
    getState: () => state,
    onStateChange: (listener: (next: ConnectionState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onInboundActivity: () => () => {}
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests only send and read the state.
    client: createStableLogicalRpcClient(session as unknown as RpcClient, 'lan'),
    sent,
    reconnect: () => {
      move('connected')
      link.resolve()
    },
    drop: () => {
      link = Promise.withResolvers<void>()
      move('reconnecting')
      tracker.rejectAll('Connection closed', { deliveryUnknown: true })
    }
  }
}
