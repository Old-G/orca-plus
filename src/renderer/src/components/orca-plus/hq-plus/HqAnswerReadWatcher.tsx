// Custom build (owner-asks, F1 25.12): tells the host which answers were read in a focused window, wherever
// the chat is drawn. The rule itself is shared with the phone (hq-answer-read).
import { useEffect } from 'react'
import {
  createHqAnswerReader,
  HQ_ANSWER_LOOK_MS,
  hqAnswerReadAfter,
  type HqChatSight
} from '../../../../../shared/hq-answer-read'
import { hqOwnerAskUnread, type HqOwnerAskSeen } from '../../../../../shared/hq-owner-asks'
import { hqOwnerAsksNow, noteHqAsksSeen, useHqOwnerAsksShown } from './hq-owner-asks-store'

function sightOf(chat: Element, answerItemId: string | null): HqChatSight {
  const scroller = chat.querySelector('[data-native-chat-scroll]')
  const row =
    answerItemId === null
      ? null
      : chat.querySelector(`[data-native-chat-message-id="${CSS.escape(answerItemId)}"]`)
  const words = row && [...row.querySelectorAll('[data-native-chat-find-entry]')].at(-1)
  return {
    scroller,
    // An older page's bottom is not the chat's end.
    fromEnd:
      scroller && !chat.hasAttribute('data-native-chat-older-page')
        ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
        : null,
    answer: row && { row, words: words ?? row }
  }
}

function readAfter(ask: HqOwnerAskSeen): number | null {
  const chats = document.querySelectorAll(`[data-native-chat-of="${CSS.escape(ask.sessionId)}"]`)
  for (const chat of chats) {
    const after = hqAnswerReadAfter(ask, sightOf(chat, ask.answerItemId))
    if (after !== null) {
      return after
    }
  }
  return null
}

export function HqAnswerReadWatcher(): null {
  const shown = useHqOwnerAsksShown()
  useEffect(() => {
    if (!shown) {
      return
    }
    const look = createHqAnswerReader(noteHqAsksSeen)
    const timer = window.setInterval(() => {
      const looking = document.hasFocus() && !document.hidden
      look(looking ? hqOwnerAsksNow().filter(hqOwnerAskUnread) : [], readAfter, Date.now())
    }, HQ_ANSWER_LOOK_MS)
    return () => window.clearInterval(timer)
  }, [shown])
  return null
}
