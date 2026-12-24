// Custom build (T8, owner 24.12): «Open chat» on a Router card. It has its own state, so a chat slow to open
// never locks the card's «Close», and a chat that cannot be opened is said on the card in plain words.
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { openHqRouterChat } from '../hq/hq-open-chat-or-lead-live'

type Outcome = Awaited<ReturnType<typeof openHqRouterChat>>

export function useHqPlusRouterOpen(
  sessionId: string | null,
  /** The chat itself, or the one its work goes on in, is on screen. */
  onShown?: () => void
): { opening: boolean; outcome: Outcome | null; open: () => void } {
  const [opening, setOpening] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const open = (): void => {
    if (!sessionId) {
      return
    }
    setOpening(true)
    setOutcome(null)
    void openHqRouterChat(sessionId)
      .catch((): Outcome => 'none')
      .then((result) => {
        setOpening(false)
        setOutcome(result)
        if (result === 'chat') {
          onShown?.()
        }
      })
  }
  return { opening, outcome, open }
}

export function HqPlusRouterOpenNote({
  outcome
}: {
  outcome: Outcome | null
}): React.JSX.Element | null {
  const t = useTranslate()
  if (outcome === 'none') {
    return (
      <p className="hqr-why" role="status">
        {t(
          'auto.hqPlus.router.chatGone',
          'This chat is closed, and no open chat carries its work on. You can close the card.'
        )}
      </p>
    )
  }
  return outcome === 'lead' ? (
    <p className="hqr-why" role="status">
      {t(
        'auto.hqPlus.router.leadOpened',
        'This chat is closed. Its likely Lead is open instead; nothing was sent there.'
      )}
    </p>
  ) : null
}
