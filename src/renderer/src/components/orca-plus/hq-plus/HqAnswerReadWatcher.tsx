// Custom build (owner-asks, F1 25.12): an answer is read once its last words stood on screen for three
// seconds in a focused window, wherever the chat is drawn. Opening the chat reads nothing by itself: half of
// the answers have later turns under them (measured 18–24.12).
import { useEffect } from 'react'
import { hqOwnerAskUnread, type HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import { hqAskReadTarget, hqAsksReadTogether } from '../../../../../shared/hq-owner-ask-strip'
import { hqOwnerAsksNow, noteHqAsksSeen, subscribeHqOwnerAsks } from './hq-owner-asks-store'

const LOOK_MS = 1_000
const READ_AFTER_MS = 3_000
/** Half a line of text: the last line itself, not the space under it. */
const LAST_LINE_PX = 10

/** The end of the message is what a reader sees there: not still below, scrolled away, folded, or under
 *  another panel. Why the end: a long answer's first lines on screen are not the answer read. */
export function messageEndInSight(itemId: string, doc: Document = document): boolean {
  return [
    ...doc.querySelectorAll<HTMLElement>(`[data-native-chat-message-id="${CSS.escape(itemId)}"]`)
  ].some((row) => {
    // The words without the row's own buttons under them.
    const words = [...row.querySelectorAll<HTMLElement>('[data-native-chat-find-entry]')].at(-1)
    const box = (words ?? row).getBoundingClientRect()
    if (box.height === 0) {
      return false
    }
    const y = box.bottom - Math.min(LAST_LINE_PX, box.height / 2)
    // Why three points: a floating button may cover one of them.
    return [0.1, 0.5, 0.9].some((part) => {
      const hit = doc.elementFromPoint(box.left + box.width * part, y)
      return hit !== null && row.contains(hit)
    })
  })
}

const keyOf = (ask: HqOwnerAskSeen): string => `${ask.sessionId} ${hqAskReadTarget(ask)}`

export function HqAnswerReadWatcher(): null {
  useEffect(() => {
    const since = new Map<string, number>()
    const sending = new Set<string>()
    const look = (): void => {
      const unread = hqOwnerAsksNow().filter(hqOwnerAskUnread)
      if (!document.hasFocus() || document.hidden || unread.length === 0) {
        since.clear()
        return
      }
      const now = Date.now()
      const seen = new Set<string>()
      for (const ask of unread) {
        const key = keyOf(ask)
        const target = hqAskReadTarget(ask)
        if (!target || seen.has(key) || sending.has(key) || !messageEndInSight(target)) {
          continue
        }
        seen.add(key)
        const from = since.get(key) ?? now
        since.set(key, from)
        if (now - from >= READ_AFTER_MS) {
          sending.add(key)
          void noteHqAsksSeen(ask.sessionId, hqAsksReadTogether(unread, ask)).finally(() =>
            sending.delete(key)
          )
        }
      }
      for (const key of since.keys()) {
        if (!seen.has(key)) {
          since.delete(key)
        }
      }
    }
    const stop = subscribeHqOwnerAsks(() => {})
    const timer = window.setInterval(look, LOOK_MS)
    return () => {
      stop()
      window.clearInterval(timer)
    }
  }, [])
  return null
}
