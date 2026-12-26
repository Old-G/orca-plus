// Custom build (hq-mobile): one HQ read polled from the Mac while its tab is open — HQ has no stream
// for clients off the Mac.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const REFRESH_MS = 30_000

export type MobileHqPoll<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  /** `loadedAt` dates the ages on the page; `failure`: why the reread since then brought nothing. */
  | { status: 'ready'; value: T; loadedAt: number; failure?: string }

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useMobileHqPoll<T>(
  client: RpcClient | null,
  /** Must keep one identity across renders (module scope or useCallback), or every render reloads. */
  read: (client: RpcClient, signal: AbortSignal) => Promise<{ value: T } | { error: string }>,
  /** A failed reread leaves the last value on the page. */
  keepLast = false,
  /** While false nothing is asked and what was read stays. */
  active = true
): { state: MobileHqPoll<T>; refresh: () => void } {
  const [result, setResult] = useState<{
    client: RpcClient
    read: typeof read
    state: MobileHqPoll<T>
  } | null>(null)
  const latest = useRef(new AbortController())
  const failed = useRef(false)
  const links = useRef(0)
  const refreshAgain = useRef(() => {})
  const state: MobileHqPoll<T> =
    result && result.client === client && result.read === read
      ? result.state
      : { status: 'loading' }
  const refresh = useCallback(() => {
    if (!client) {
      return
    }
    latest.current.abort()
    const request = new AbortController()
    latest.current = request
    const link = links.current
    const setState = (value: MobileHqPoll<T>) => {
      if (!request.signal.aborted) {
        failed.current = value.status === 'error'
        // Why: a change of path says `connected` first and only then fails what the old path carried.
        if (failed.current && links.current !== link) {
          refreshAgain.current()
          return
        }
        setResult((last) =>
          keepLast &&
          value.status === 'error' &&
          last?.state.status === 'ready' &&
          last.client === client &&
          last.read === read
            ? { ...last, state: { ...last.state, failure: value.message } }
            : { client, read, state: value }
        )
      }
    }
    void read(client, request.signal)
      .then((result) =>
        setState(
          'error' in result
            ? { status: 'error', message: result.error }
            : { status: 'ready', value: result.value, loadedAt: Date.now() }
        )
      )
      .catch((error: unknown) => setState({ status: 'error', message: errorText(error) }))
  }, [client, read, keepLast])
  useLayoutEffect(() => {
    refreshAgain.current = refresh
  }, [refresh])
  useEffect(() => {
    if (!active) {
      return
    }
    failed.current = false
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    // Why: a link lost in sleep fails the read, and the page must not keep that error once it is back.
    const stop = client?.onStateChange((state) => {
      if (state === 'connected') {
        links.current++
        if (failed.current) {
          refresh()
        }
      }
    })
    return () => {
      latest.current.abort()
      clearInterval(timer)
      stop?.()
    }
  }, [client, refresh, active])
  return { state, refresh }
}
