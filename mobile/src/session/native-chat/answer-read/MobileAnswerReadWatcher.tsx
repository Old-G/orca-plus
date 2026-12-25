// Custom build (owner-asks, F3): an answer the owner reads in a chat on the phone is read on the Mac too.
import { useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { onPageAppInactive } from '../../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import {
  HQ_ANSWER_LOOK_MS,
  hqAnswerReadAfter,
  type HqChatSight
} from '../../../../../src/shared/hq-answer-read'
import type { HqOwnerAskSeen } from '../../../../../src/shared/hq-owner-asks'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatRootItemSourceContext } from '../transcript/projection/mobile-native-chat-item-read'
import type { MobileNativeChatRowKeys } from '../transcript/projection/mobile-native-chat-row-keys'
import { mobileNativeChatRowId } from '../transcript/viewport/mobile-native-chat-reading-place'
import { createMobileAnswerRead, phoneHasOutcome } from './mobile-answer-read'

type Chat = {
  messages: readonly NativeChatMessage[]
  rows: readonly NativeChatMessage[]
  rowKeys: Pick<MobileNativeChatRowKeys, 'keyOf'>
}

function scrollerOf(rowBox: Element | null): Element | null {
  let node = rowBox?.parentElement ?? null
  while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY)) {
    node = node.parentElement
  }
  return node
}

function sightOf(place: Element, ask: HqOwnerAskSeen, { rows, rowKeys }: Chat): HqChatSight {
  const scroller = scrollerOf(place.parentElement?.querySelector('[data-chat-rows]') ?? null)
  const answer = rows.find((row) => row.id === ask.answerItemId)
  const rowId = answer && mobileNativeChatRowId(rowKeys.keyOf(answer))
  const row =
    rowId === undefined
      ? undefined
      : [...(scroller?.querySelectorAll('[data-testid^="chat-row:"]') ?? [])].find(
          (node) => node.getAttribute('data-testid') === rowId
        )
  return {
    scroller,
    // The page list is laid out from its end: 0 there, negative above it.
    fromEnd: scroller && Math.abs(scroller.scrollTop),
    answer: row ? { row, words: row } : null
  }
}

export function MobileAnswerReadWatcher({
  agentWorking,
  ...chat
}: Chat & { agentWorking?: boolean }): React.JSX.Element | null {
  const source = useContext(MobileNativeChatRootItemSourceContext)
  const client = source?.client
  const sessionId = source?.sessionId
  const place = useRef<HTMLSpanElement>(null)
  const now = { ...chat, detail: source?.messageDetail }
  const drawn = useRef(now)
  useLayoutEffect(() => {
    drawn.current = now
  })
  const answers = useMemo(
    () => (client && sessionId ? createMobileAnswerRead({ client, sessionId }) : null),
    [client, sessionId]
  )
  const lastId = chat.messages.at(-1)?.id
  useEffect(() => answers?.chatChanged(), [answers, lastId, agentWorking === true])
  useEffect(() => {
    if (!answers || typeof document === 'undefined') {
      return
    }
    // The app switcher leaves the page visible; nothing says he is back but a touch or a new showing.
    let away = false
    const back = (): void => {
      away = false
    }
    const stopInactive = onPageAppInactive(() => {
      away = true
    })
    const look = (): void => {
      const at = place.current
      const looking = at !== null && !away && !document.hidden
      answers.look(
        looking
          ? (ask, wroteOn) =>
              phoneHasOutcome(
                ask,
                drawn.current.messages,
                // Why his next message lifts it: he went on from the answer, and reads the chat from its end.
                (id) => !wroteOn && /available|partial/.test(drawn.current.detail?.state(id) ?? '')
              )
                ? hqAnswerReadAfter(ask, sightOf(at, ask, drawn.current))
                : null
          : null,
        Date.now()
      )
    }
    const timer = setInterval(look, HQ_ANSWER_LOOK_MS)
    document.addEventListener('visibilitychange', back)
    document.addEventListener('pointerdown', back, true)
    return () => {
      clearInterval(timer)
      stopInactive()
      document.removeEventListener('visibilitychange', back)
      document.removeEventListener('pointerdown', back, true)
    }
  }, [answers])
  return typeof document === 'undefined' ? null : <span ref={place} hidden />
}
