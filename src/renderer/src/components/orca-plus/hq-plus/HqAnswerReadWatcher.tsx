// Custom build (owner-asks, F1 25.12): an answer is read once its end stood on screen for three seconds in a
// focused window, wherever the chat is drawn. Opening the chat is not enough: a long answer starts above.
import { useEffect } from 'react'
import {
  hqOwnerAskOutcome,
  hqOwnerAskUnread,
  type HqOwnerAskSeen
} from '../../../../../shared/hq-owner-asks'
import { hqOwnerAsksNow, noteHqAsksSeen, useHqOwnerAsksShown } from './hq-owner-asks-store'

const LOOK_MS = 1_000
const READ_AFTER_MS = 3_000
/** Half a line of text: the last line itself, not the space under it. */
const LAST_LINE_PX = 10
/** What the transcript itself takes for its end. */
const AT_END_PX = 24

/** The strip along the element's bottom is on screen: not scrolled away, folded, or under another panel. */
function bottomInSight(element: Element, within: Element = element): boolean {
  const box = element.getBoundingClientRect()
  if (box.height === 0) {
    return false
  }
  const y = box.bottom - Math.min(LAST_LINE_PX, box.height / 2)
  // Why three points: a floating button may cover one of them.
  return [0.1, 0.5, 0.9].some((part) => {
    const hit = element.ownerDocument.elementFromPoint(box.left + box.width * part, y)
    return hit !== null && within.contains(hit)
  })
}

function messageEndInSight(chat: Element, itemId: string): boolean {
  const row = chat.querySelector(`[data-native-chat-message-id="${CSS.escape(itemId)}"]`)
  // The words without the row's own buttons under them.
  const words = row && [...row.querySelectorAll('[data-native-chat-find-entry]')].at(-1)
  return row !== null && bottomInSight(words ?? row, row)
}

/** How long the owner must look before this one is read; null while there is nothing to read in sight. */
function readAfter(ask: HqOwnerAskSeen): number | null {
  const chats = document.querySelectorAll(`[data-native-chat-of="${CSS.escape(ask.sessionId)}"]`)
  for (const chat of chats) {
    const scroller = chat.querySelector('[data-native-chat-scroll]')
    const onScreen = scroller !== null && bottomInSight(scroller)
    if (ask.state !== 'answered' || !ask.answerItemId) {
      // Nothing was answered, so there are no words to reach: he is in the chat and sees how it stands.
      if (onScreen) {
        return 0
      }
      continue
    }
    // Why the chat's end too: half of the answers have later turns under them, and he reads from the end.
    // An older page's bottom is not the chat's end.
    const atEnd =
      onScreen &&
      !chat.hasAttribute('data-native-chat-older-page') &&
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= AT_END_PX
    if (atEnd || messageEndInSight(chat, ask.answerItemId)) {
      return READ_AFTER_MS
    }
  }
  return null
}

const keyOf = (ask: HqOwnerAskSeen): string =>
  `${ask.sessionId} ${ask.askId} ${hqOwnerAskOutcome(ask)}`

export function HqAnswerReadWatcher(): null {
  const shown = useHqOwnerAsksShown()
  useEffect(() => {
    if (!shown) {
      return
    }
    let since = new Map<string, number>()
    const sending = new Set<string>()
    const look = (): void => {
      const unread = hqOwnerAsksNow().filter(hqOwnerAskUnread)
      const now = Date.now()
      const inSight = new Map<string, number>()
      const read = new Map<string, HqOwnerAskSeen[]>()
      for (const ask of document.hasFocus() && !document.hidden ? unread : []) {
        const key = keyOf(ask)
        const after = sending.has(key) ? null : readAfter(ask)
        if (after === null) {
          continue
        }
        const from = since.get(key) ?? now
        inSight.set(key, from)
        if (now - from >= after) {
          read.set(ask.sessionId, [...(read.get(ask.sessionId) ?? []), ask])
        }
      }
      since = inSight
      for (const [sessionId, asks] of read) {
        const keys = asks.map(keyOf)
        keys.forEach((key) => sending.add(key))
        void noteHqAsksSeen(sessionId, asks).finally(() =>
          keys.forEach((key) => sending.delete(key))
        )
      }
    }
    const timer = window.setInterval(look, LOOK_MS)
    return () => window.clearInterval(timer)
  }, [shown])
  return null
}
