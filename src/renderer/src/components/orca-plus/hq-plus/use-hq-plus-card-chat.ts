// Custom build (hq-card-to-chat): «To chat» as a card's button uses it. The opener loads on the press: the
// bell and the popups are drawn at launch and need none of it.
import { useState } from 'react'
import type { HqPlusChatCard } from './hq-plus-card-chat'

/** Apart from the card's own run: a start neither locks its decisions nor clears the typed note. */
export function useHqPlusCardChat(card: () => HqPlusChatCard): {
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
    setPending(true)
    setError(null)
    void import('./hq-plus-card-chat')
      .then(({ openHqPlusCardChat }) => openHqPlusCardChat(card()))
      .then((result) => setError(result.ok ? null : result.message))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setPending(false))
  }
  return { pending, error, open }
}
