// Custom build (oge-view): OGE's last answer, held in main so the Mac, the phone, the RPC and the push count
// all draw from the same one. Read only while the owner's switch says `oge`.
import type { OgeAnswer } from '../../shared/oge-answer'
import type { CustomBuildSettings } from '../../shared/custom-build-settings'
import { ogeAnswerAt, readOgeFile, type OgeFile } from './oge-hints'

const EVERY_MS = 5_000

type EngineSettings = Pick<CustomBuildSettings, 'hqRouterEngine'>

let settings: () => EngineSettings = () => ({})
let last: OgeFile = { ok: false, why: 'no-file' }
let source: string | undefined

/** Null: the old router. */
export function ogeAnswerNow(now = Date.now()): OgeAnswer | null {
  return settings().hqRouterEngine === 'oge' ? ogeAnswerAt(last, now) : null
}

/** What OGE says now, also while the old router draws the cards: only to compare the two. */
export async function ogeAnswerForLog(): Promise<OgeAnswer> {
  return ogeAnswerNow() ?? ogeAnswerAt(await readOgeFile(source), Date.now())
}

export type OgeViewWatch = { check(): Promise<void>; stop(): void }

/** `onChange`: the cards may look different although nothing was written to the inbox. */
export function watchOgeView(
  read: () => EngineSettings,
  onChange: () => void,
  file?: string
): OgeViewWatch {
  settings = read
  source = file
  let shown = JSON.stringify(ogeAnswerNow())
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const check = async (): Promise<void> => {
    if (read().hqRouterEngine === 'oge') {
      const next = await readOgeFile(file)
      if (stopped) {
        return
      }
      last = next
    }
    const now = JSON.stringify(ogeAnswerNow())
    if (now !== shown) {
      shown = now
      onChange()
    }
  }
  const tick = (): void => {
    void check()
      .catch((error: unknown) => console.warn('[oge-view] check failed:', error))
      .finally(() => {
        if (!stopped) {
          timer = setTimeout(tick, EVERY_MS)
          timer.unref()
        }
      })
  }
  tick()
  return {
    check,
    stop: () => {
      stopped = true
      clearTimeout(timer)
      settings = () => ({})
      last = { ok: false, why: 'no-file' }
    }
  }
}
