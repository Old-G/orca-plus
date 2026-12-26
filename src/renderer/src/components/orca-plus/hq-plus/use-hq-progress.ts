// Custom build (P5): what Progress is drawn from, asked again while it is on screen — a recorded stage
// sends no event. A failed read keeps the lines already shown and says why they are old.
import { useEffect, useState } from 'react'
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

export function useHqProgress(enabled: boolean): HqProgressRead {
  const [read, setRead] = useState<HqProgressRead>({ facts: null, readAt: null, error: null })
  useEffect(() => {
    if (!enabled) {
      return
    }
    let alive = true
    let asking = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const ask = async (): Promise<void> => {
      if (asking || document.hidden) {
        return
      }
      clearTimeout(timer)
      asking = true
      const reply = await hqPlusCall('hq.workStages', {})
      asking = false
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
      timer = setTimeout(() => void ask(), HQ_PROGRESS_POLL_MS)
    }
    const onShown = (): void => void ask()
    void ask()
    document.addEventListener('visibilitychange', onShown)
    return () => {
      alive = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onShown)
    }
  }, [enabled])
  return read
}
