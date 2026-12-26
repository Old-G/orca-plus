// Custom build (P5): what Progress is drawn from, asked again while it is on screen — a recorded stage
// sends no event. A failed read keeps the lines already shown and says why they are old.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { HqProgressFacts } from '../../../../../shared/hq-progress'
import { isHqProgressFacts } from '../../../../../shared/hq-plus-rpc-readers'
import { hqPlusCall } from './use-hq-plus-data'

export const HQ_PROGRESS_POLL_MS = 15_000

export type HqProgressRead = {
  facts: HqProgressFacts | null
  /** When `facts` came; null before the first ones. */
  readAt: number | null
  /** Why the last read brought nothing: the host's own words, or an answer without the plans. */
  error: { kind: 'failed'; reason: string } | { kind: 'old-host' } | null
}

type Ask = () => Promise<void>

export function useHqProgress(enabled: boolean): HqProgressRead & { refresh: Ask } {
  const [last, setRead] = useState<HqProgressRead>({ facts: null, readAt: null, error: null })
  const again = useRef<Ask | null>(null)
  useEffect(() => {
    if (!enabled) {
      return
    }
    let alive = true
    let asking: Promise<void> | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async (): Promise<void> => {
      const reply = await hqPlusCall('hq.workStages', {})
      asking = null
      if (!alive) {
        return
      }
      if (!reply.ok) {
        setRead((last) => ({ ...last, error: { kind: 'failed', reason: reply.message } }))
      } else if (isHqProgressFacts(reply.result)) {
        setRead({ facts: reply.result, readAt: Date.now(), error: null })
      } else {
        setRead((last) => ({ ...last, error: { kind: 'old-host' } }))
      }
      timer = setTimeout(ask, HQ_PROGRESS_POLL_MS)
    }
    const ask = (): void => {
      if (asking || document.hidden) {
        return
      }
      clearTimeout(timer)
      asking = read()
    }
    // Why wait first: a read begun before the press would bring back the tasks it took off.
    again.current = async () => {
      await asking
      if (alive) {
        clearTimeout(timer)
        asking ??= read()
        await asking
      }
    }
    ask()
    document.addEventListener('visibilitychange', ask)
    return () => {
      alive = false
      clearTimeout(timer)
      again.current = null
      document.removeEventListener('visibilitychange', ask)
    }
  }, [enabled])
  const refresh = useCallback(async () => again.current?.(), [])
  return { ...last, refresh }
}
