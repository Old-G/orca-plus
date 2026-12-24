// Custom build (oge-view): OGE's last answer, held in main so the Mac, the phone, the RPC and the push count
// all draw from the same one. Read only while the owner's switch says `oge`.
import type { OgeAnswer, OgeChatOpen, OgeWhy } from '../../shared/oge-answer'
import type { CustomBuildSettings } from '../../shared/custom-build-settings'
import { ogeAnswerAt, readOgeFile, type OgeFile } from './oge-hints'

const EVERY_MS = 5_000

type EngineSettings = Pick<CustomBuildSettings, 'hqRouterEngine'>

let settings: () => EngineSettings = () => ({})
/** Null: not read since the switch was turned to `oge`. */
let last: OgeFile | null = null
let source: string | undefined
let wasOn = false

/** Null: the old router, also until the file is first read. */
export function ogeAnswerNow(now = Date.now()): OgeAnswer | null {
  return last && settings().hqRouterEngine === 'oge' ? ogeAnswerAt(last, now) : null
}

/** Whether OGE's view was on since the start: a phone may still show its cards after the switch back. */
export const ogeViewWasOn = (): boolean => wasOn

/** Why the cards are drawn the old way although the switch says `oge`. */
export function ogeWhyNow(): OgeWhy | null {
  const answer = ogeAnswerNow()
  return !answer || answer.ok ? null : answer.why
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
  file?: string,
  isOpen: OgeChatOpen = () => null
): OgeViewWatch {
  settings = read
  source = file
  // Why with the closed chats: a chat can close while OGE's answer stays the same.
  const look = (): string => {
    const answer = ogeAnswerNow()
    const chats = answer?.ok ? Object.values(answer.hints).flatMap(({ chat }) => chat ?? []) : []
    return JSON.stringify([answer, [...new Set(chats)].filter((chat) => isOpen(chat) === false)])
  }
  let shown = look()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const check = async (): Promise<void> => {
    if (read().hqRouterEngine === 'oge') {
      const next = await readOgeFile(file)
      if (stopped) {
        return
      }
      // Why asked again: the switch may have been turned back while the file was read.
      last = read().hqRouterEngine === 'oge' ? next : null
      wasOn ||= last !== null
    } else {
      // Why: turned on again, an old read would show its reason before the file is read.
      last = null
    }
    const now = look()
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
      last = null
      wasOn = false
    }
  }
}
