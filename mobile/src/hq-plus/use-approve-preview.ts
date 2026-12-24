// Custom build (hq-plus-views): the Mac's own look at a held message, kept fresh while its card is in sight.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { BoardPreview } from '../../../src/shared/rpc-contract/hq-board-params'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { boardReview } from './hq-plus-phone-operations'

/** The Mac's pass lasts three minutes; counted on the phone's clock, as the two may differ. */
const AGAIN_MS = 150_000
const AFTER_ERROR_MS = 30_000

export type ApprovePreview = {
  preview: BoardPreview | null
  /** Why the Mac shows nothing here. */
  stop: 'denied' | 'mac-only' | 'gone' | null
  failed: boolean
}
const NOTHING: ApprovePreview = { preview: null, stop: null, failed: false }

const pageShown = (): boolean => typeof document === 'undefined' || !document.hidden

/** Whether the owner can see the box; true when nothing can tell. */
function useInSight() {
  const [inSight, setInSight] = useState(() => typeof IntersectionObserver === 'undefined')
  const [page, setPage] = useState(pageShown)
  const node = useRef<HTMLDivElement | null>(null)
  const box = useCallback((next: HTMLDivElement | null) => {
    node.current = next
  }, [])
  useLayoutEffect(() => {
    if (!node.current || typeof IntersectionObserver === 'undefined') {
      setInSight(true)
      return
    }
    const observer = new IntersectionObserver((seen) =>
      setInSight(!!seen[seen.length - 1]?.isIntersecting)
    )
    observer.observe(node.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (typeof document === 'undefined') {
      return
    }
    const look = () => setPage(pageShown())
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [])
  return { box, visible: inSight && page }
}

export function useApprovePreview(
  client: RpcClient | null,
  draftId: string,
  kind: 'preview' | 'ask' = 'preview'
) {
  const { box, visible } = useInSight()
  const [state, setState] = useState<ApprovePreview>(NOTHING)
  const due = useRef(0)
  useLayoutEffect(() => {
    due.current = 0
    setState(NOTHING)
  }, [client, draftId])
  const over = state.stop === 'mac-only' || state.stop === 'gone'
  useEffect(() => {
    if (!client || !visible || over) {
      return
    }
    let left = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const next = (ms: number | null): void => {
      due.current = Date.now() + (ms ?? AFTER_ERROR_MS)
      if (ms !== null) {
        timer = setTimeout(() => void read(), ms)
      }
    }
    const read = async (): Promise<void> => {
      try {
        const result = await runRpcOperation(client, boardReview, { kind, draftId })
        if (left) {
          return
        }
        if (result.kind === 'preview' && result.preview.draftId === draftId) {
          setState({ preview: result.preview, stop: null, failed: false })
          next(AGAIN_MS)
        } else if (result.kind === 'denied' || result.kind === 'changed') {
          const stop =
            result.kind === 'denied' ? 'denied' : result.why === 'mac-only' ? 'mac-only' : 'gone'
          setState({ preview: null, stop, failed: false })
          // Asked again only when the owner comes back to the card, maybe with the permission given.
          next(null)
        } else {
          throw new Error('Not a preview of this message')
        }
      } catch {
        if (!left) {
          setState((now) => ({ ...now, failed: true }))
          next(AFTER_ERROR_MS)
        }
      }
    }
    const wait = due.current - Date.now()
    if (wait > 0) {
      timer = setTimeout(() => void read(), wait)
    } else {
      void read()
    }
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [client, draftId, kind, visible, over])
  return { ...state, box }
}
