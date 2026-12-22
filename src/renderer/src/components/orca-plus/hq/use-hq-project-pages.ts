// Custom build (hq): HQ's project pages, read again whenever the HQ folder setting changes.
import { useEffect, useState } from 'react'
import type { HqProjectPage } from '../../../../../shared/hq-project-pages'
import { useAppStore } from '@/store'

export type HqProjectPagesState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'ready'; pages: HqProjectPage[] }
  | { status: 'error'; message: string }

type Loaded = { hqPath: string; state: HqProjectPagesState }

/** `rereadMs`: for a reader that never unmounts; a failed reread keeps the last good pages. */
export function useHqProjectPages(rereadMs?: number): HqProjectPagesState {
  const hqPath = useAppStore((s) => s.settings?.hqPath ?? null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  useEffect(() => {
    if (!hqPath) {
      return
    }
    let alive = true
    const settle = (state: HqProjectPagesState): void => {
      if (alive) {
        setLoaded((last) =>
          state.status === 'error' && last?.hqPath === hqPath && last.state.status === 'ready'
            ? last
            : { hqPath, state }
        )
      }
    }
    const read = (): void => {
      void window.api.hqProjects
        .list()
        .then((result) =>
          settle(
            result.ok
              ? { status: 'ready', pages: result.pages }
              : { status: 'error', message: result.error }
          )
        )
        .catch((error: unknown) => settle({ status: 'error', message: String(error) }))
    }
    read()
    const timer = rereadMs ? setInterval(read, rereadMs) : null
    return () => {
      alive = false
      if (timer) {
        clearInterval(timer)
      }
    }
  }, [hqPath, rereadMs])
  if (!hqPath) {
    return { status: 'off' }
  }
  return loaded?.hqPath === hqPath ? loaded.state : { status: 'loading' }
}
