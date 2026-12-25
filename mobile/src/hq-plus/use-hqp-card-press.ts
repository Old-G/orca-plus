import { useRef, useState } from 'react'
import type { HqPlusPhoneResult } from './hq-plus-phone-actions'
import type { HqpCardHold } from './hqp-card-hold'

/** One press at a time on one card: what is on its way, and why the last press did not go through. */
export function useHqpCardPress(hold: HqpCardHold | undefined, onTaken: () => void) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Why a ref: two taps in one frame both see the state from before the first.
  const running = useRef(false)
  const run = (key: string, action: () => Promise<HqPlusPhoneResult>): void => {
    if (running.current) {
      return
    }
    if (hold && !hold.begin()) {
      setError(null)
      return
    }
    running.current = true
    setBusy(key)
    setError(null)
    void action()
      .then((result) => {
        hold?.end(result.ok ? null : result.message)
        if (result.ok) {
          onTaken()
        } else {
          setError(result.message)
        }
      })
      .finally(() => {
        running.current = false
        setBusy(null)
      })
  }
  return { busy, error, run }
}
