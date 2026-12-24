// Custom build (hq-card-to-chat): «To chat» as a card's button uses it. The opener loads on the press: the
// bell and the popups are drawn at launch and need none of it.
import { useState } from 'react'
import type { HqPlusChatCard } from './hq-plus-card-chat'

/** Apart from the card's own run: a start neither locks its decisions nor clears the typed note. */
export function useHqPlusCardChat(
  card: () => HqPlusChatCard,
  /** Told even when the button is gone by then: the bell closes on the press. */
  onError?: (message: string) => void
): {
  pending: boolean
  error: string | null
  open: () => void
} {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = (): void => {
    if (pending) {
      return
    }
    const fail = (message: string): void => {
      setError(message)
      onError?.(message)
    }
    setPending(true)
    setError(null)
    void import('./hq-plus-card-chat')
      .then(({ openHqPlusCardChat }) => openHqPlusCardChat(card()))
      .then((result) => {
        if (!result.ok) {
          fail(result.message)
        }
      })
      .catch((cause: unknown) => fail(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setPending(false))
  }
  return { pending, error, open }
}
