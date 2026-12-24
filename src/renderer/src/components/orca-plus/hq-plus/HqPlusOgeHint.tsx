// Custom build (oge-hint): «OGE would suggest: …» on an incoming card. Words only: it picks nothing.
import { createContext, useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { readHqIntake } from '../../../../../shared/hq-slack-intake'
import { ogeHintKey, type OgeHint } from '../../../../../shared/oge-hint'
import { incomingChatTitle } from './IncomingContext'
import type { HqPlusLogContext } from './HqPlusLog'
import { useOgeHint } from './use-oge-hint'

/** The chats by the names HQ+ shows them under; a card alone knows only its own chat. */
export const HqPlusOgeChats = createContext<HqPlusLogContext['chatOf']>(() => null)

/** On a card drawn by OGE's answer its address is the answer: it may come from another line of the pile. */
function answerOf(item: PulseInboxItem | null | undefined, hint: OgeHint | null): OgeHint | null {
  const engine = item?.engine
  if (!engine?.trust) {
    return hint
  }
  const { trust, chat } = engine
  const route = readHqIntake(item?.refId ?? null)?.route
  const named = route?.target === chat ? (route?.targetTitle ?? null) : null
  return { trust, chat, name: hint?.chat === chat ? hint.name : named }
}

export function HqPlusOgeHint({
  item
}: {
  item: PulseInboxItem | null | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const chatOf = useContext(HqPlusOgeChats)
  const hint = answerOf(item, useOgeHint(ogeHintKey(item)))
  const { work, closed } = item?.engine ?? {}
  if (work) {
    return (
      <p className="hqp-oge" dir="auto">
        {t('auto.hqIncoming.ogeClosedWork', 'Work «{{work}}», its chat is closed', { work })}
      </p>
    )
  }
  if (!hint) {
    // Why `engine`: only a card OGE has in its list may wait for its answer.
    return item?.engine ? (
      <p className="hqp-oge">{t('auto.hqIncoming.ogeNoAnswer', 'OGE has not answered yet')}</p>
    ) : null
  }
  if (hint.trust === 'sort') {
    return (
      <p className="hqp-oge">
        {item?.engine && readHqIntake(item.refId)?.route
          ? t('auto.hqIncoming.ogeOldAddress', 'OGE does not know, the address is the old router’s')
          : t('auto.hqIncoming.ogeUnknown', 'OGE does not know, the choice is yours')}
      </p>
    )
  }
  const chat = incomingChatTitle(
    { kind: 'chat', sessionId: hint.chat ?? undefined, label: hint.name ?? '' },
    chatOf
  )
  // Why: an id says nothing to the owner, so a chat without a name gives no line.
  if (!chat) {
    return null
  }
  return (
    <p className="hqp-oge" dir="auto">
      {closed
        ? t('auto.hqIncoming.ogeClosedChat', 'OGE names {{chat}}, but that chat is closed', {
            chat
          })
        : hint.trust === 'exact'
          ? t('auto.hqIncoming.ogeExact', 'OGE would suggest: {{chat}}', { chat })
          : t('auto.hqIncoming.ogeGuess', 'OGE would suggest: {{chat}}, a guess', { chat })}
    </p>
  )
}
