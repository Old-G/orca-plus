import { createStableLogicalRpcClient } from '../transport/connection/stable-logical-rpc-client'
import type { ConnectionState } from '../transport/connection/connection-state'
import { RpcClientRequestTracker } from '../transport/rpc/rpc-client-request-tracker'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** The app's own request path over a link the test takes down and brings back. */
export function createOfflineRpcClient(answer?: (method: string, params: unknown) => unknown): {
  client: RpcClient
  /** What reached the computer. */
  sent: { method: string; params: unknown }[]
  reconnect: () => void
  /** The link goes; a request already sent never hears back. */
  drop: () => void
  /** Sleep gives a relay link up for good: until `replace` the client refuses everything at once. */
  retire: () => void
  replace: () => Promise<void>
  /** Another path takes over while the lost one still holds unsent requests. */
  switchPath: () => Promise<void>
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
      const result = answer?.(frame.method, frame.params)
      if (result !== undefined) {
        queueMicrotask(() =>
          tracker.resolve({ id: frame.id, ok: true, result, _meta: { runtimeId: 'runtime-1' } })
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
    onInboundActivity: () => () => {},
    close: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests only send and read the state.
  const physical = session as unknown as RpcClient
  const client = createStableLogicalRpcClient(physical, 'lan')
  return {
    client,
    sent,
    reconnect: () => {
      move('connected')
      link.resolve()
    },
    drop: () => {
      link = Promise.withResolvers<void>()
      move('reconnecting')
      tracker.rejectAll('Connection closed', { deliveryUnknown: true })
    },
    retire: () => client.suspendActiveSession(),
    replace: () => client.migrateTo(physical, 'relay'),
    switchPath: async () => {
      // The new path is up at once; the old one fails what it still held only when it is closed.
      const held = link
      link = Promise.withResolvers<void>()
      held.promise.catch(() => {})
      const old = { ...session }
      session.close = () => {
        session.close = old.close
        held.reject(new Error('RPC interrupted by connection migration'))
      }
      state = 'connected'
      link.resolve()
      await client.migrateTo(physical, 'relay')
    }
  }
}
