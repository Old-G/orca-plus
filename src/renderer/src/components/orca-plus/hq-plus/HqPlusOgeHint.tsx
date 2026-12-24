// Custom build (oge-hint): «OGE would suggest: …» on an incoming card. Words only: it picks nothing.
import { createContext, useContext } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { ogeHintKey } from '../../../../../shared/oge-hint'
import { incomingChatTitle } from './IncomingContext'
import type { HqPlusLogContext } from './HqPlusLog'
import { useOgeHint } from './use-oge-hint'

/** The chats by the names HQ+ shows them under; a card alone knows only its own chat. */
export const HqPlusOgeChats = createContext<HqPlusLogContext['chatOf']>(() => null)

export function HqPlusOgeHint({
  item
}: {
  item: PulseInboxItem | null | undefined
}): React.JSX.Element | null {
  const t = useTranslate()
  const chatOf = useContext(HqPlusOgeChats)
  const hint = useOgeHint(ogeHintKey(item))
  if (!hint) {
    return null
  }
  if (hint.trust === 'sort') {
    return (
      <p className="hqp-oge">
        {t('auto.hqIncoming.ogeUnknown', 'OGE does not know, the choice is yours')}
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
      {hint.trust === 'exact'
        ? t('auto.hqIncoming.ogeExact', 'OGE would suggest: {{chat}}', { chat })
        : t('auto.hqIncoming.ogeGuess', 'OGE would suggest: {{chat}}, a guess', { chat })}
    </p>
  )
}
