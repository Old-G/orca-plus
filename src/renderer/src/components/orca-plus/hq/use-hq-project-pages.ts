// Custom build (hq): HQ's project pages, read again whenever the HQ folder setting changes.
import { useEffect, useState } from 'react'
import type { HqProjectPage } from '../../../../../shared/hq-project-pages'
import { useAppStore } from '@/store'

export type HqProjectPagesState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'ready'; pages: HqProjectPage[] }
  | { status: 'error'; message: string }

const RETRY_MS = 30_000
// One object each: a new one per render would republish what the readers send.
const OFF: HqProjectPagesState = { status: 'off' }
const LOADING: HqProjectPagesState = { status: 'loading' }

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
    let timer: ReturnType<typeof setTimeout> | null = null
    const settle = (state: HqProjectPagesState): void => {
      if (!alive) {
        return
      }
      setLoaded((last) =>
        state.status === 'error' && last?.hqPath === hqPath && last.state.status === 'ready'
          ? last
          : { hqPath, state }
      )
      if (rereadMs) {
        timer = setTimeout(read, state.status === 'error' ? RETRY_MS : rereadMs)
      }
    }
    const read = (): void => {
      void window.api.hqProjects
        .list()
        .then((result): HqProjectPagesState =>
          result.ok
            ? { status: 'ready', pages: result.pages }
            : { status: 'error', message: result.error }
        )
        .catch((error: unknown): HqProjectPagesState => ({
          status: 'error',
          message: String(error)
        }))
        .then(settle)
    }
    read()
    return () => {
      alive = false
      if (timer) {
        clearTimeout(timer)
      }
    }
  }, [hqPath, rereadMs])
  if (!hqPath) {
    return OFF
  }
  return loaded?.hqPath === hqPath ? loaded.state : LOADING
}
