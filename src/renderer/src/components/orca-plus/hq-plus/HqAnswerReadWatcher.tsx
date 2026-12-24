// Custom build (owner-asks, F1 25.12): an answer is read once its last words stood on screen for three
// seconds in a focused window, wherever the chat is drawn. Opening the chat reads nothing by itself: half of
// the answers have later turns under them (measured 18–24.12).
import { useEffect } from 'react'
import { hqOwnerAskUnread, type HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import { hqAskReadTarget, hqAsksReadTogether } from '../../../../../shared/hq-owner-ask-strip'
import { hqOwnerAsksNow, noteHqAsksSeen, subscribeHqOwnerAsks } from './hq-owner-asks-store'

const LOOK_MS = 1_000
const READ_AFTER_MS = 3_000
/** Less than a line of text in sight is not reading. */
const MIN_SEEN_PX = 16

/** The message itself is what a reader sees there: not scrolled away, folded, or under another panel. */
export function messageInSight(itemId: string, doc: Document = document): boolean {
  const view = doc.defaultView
  return [
    ...doc.querySelectorAll<HTMLElement>(`[data-native-chat-message-id="${CSS.escape(itemId)}"]`)
  ].some((row) => {
    const box = row.getBoundingClientRect()
    const top = Math.max(box.top, 0)
    const bottom = Math.min(box.bottom, view?.innerHeight ?? 0)
    const x = (Math.max(box.left, 0) + Math.min(box.right, view?.innerWidth ?? 0)) / 2
    if (bottom - top < Math.min(MIN_SEEN_PX, box.height) || box.height === 0) {
      return false
    }
    // Why three points: a long answer may have only its end in the chat's own scroller.
    return [top + 8, (top + bottom) / 2, bottom - 8].some((y) => {
      const hit = doc.elementFromPoint(x, Math.min(Math.max(y, top), bottom - 1))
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
        if (!target || seen.has(key) || sending.has(key) || !messageInSight(target)) {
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
