// Custom build (hq-mobile): one HQ read polled from the Mac while its tab is open — HQ has no stream
// for clients off the Mac.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const REFRESH_MS = 30_000

export type MobileHqPoll<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /** `loadedAt` dates the ages on the page. */
  | { status: 'ready'; value: T; loadedAt: number }

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useMobileHqPoll<T>(
  client: RpcClient | null,
  /** Must keep one identity across renders (module scope or useCallback), or every render reloads. */
  read: (client: RpcClient) => Promise<{ value: T } | { error: string }>,
  /** A failed reread leaves the last value on the page. */
  keepLast = false
): { state: MobileHqPoll<T>; refresh: () => void } {
  const [result, setResult] = useState<{
    client: RpcClient
    read: typeof read
    state: MobileHqPoll<T>
  } | null>(null)
  const sequence = useRef(0)
  const state: MobileHqPoll<T> =
    result && result.client === client && result.read === read
      ? result.state
      : { status: 'loading' }
  const refresh = useCallback(() => {
    if (!client) {
      return
    }
    const request = ++sequence.current
    const setState = (value: MobileHqPoll<T>) => {
      if (sequence.current === request) {
        setResult((last) =>
          keepLast &&
          value.status === 'error' &&
          last?.state.status === 'ready' &&
          last.client === client &&
          last.read === read
            ? last
            : { client, read, state: value }
        )
      }
    }
    void read(client)
      .then((result) =>
        setState(
          'error' in result
            ? { status: 'error', message: result.error }
            : { status: 'ready', value: result.value, loadedAt: Date.now() }
        )
      )
      .catch((error: unknown) => setState({ status: 'error', message: errorText(error) }))
  }, [client, read, keepLast])
  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    return () => {
      sequence.current++
      clearInterval(timer)
    }
  }, [refresh])
  return { state, refresh }
}
