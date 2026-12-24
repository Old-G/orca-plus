// Custom build (hq-plus-views): a phone without the Board approvals permission is told so once over a
// list of held messages, not on every card.
import { createContext, useCallback, useContext, useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'
import { Text } from 'react-native'
import { hqpStyles } from './hq-plus-phone-theme'
import { useMobileApproveWords } from './use-mobile-approve-words'

type Tell = (card: string, denied: boolean) => void
const Denied = createContext<Tell | null>(null)

export function ApproveDeniedOnce({ children }: { children: ReactNode }) {
  const words = useMobileApproveWords()
  const [cards, setCards] = useState<ReadonlySet<string>>(new Set())
  const tell = useCallback<Tell>((card, denied) => {
    setCards((now) => {
      if (now.has(card) === denied) {
        return now
      }
      const next = new Set(now)
      if (denied) {
        next.add(card)
      } else {
        next.delete(card)
      }
      return next
    })
  }, [])
  return (
    <Denied.Provider value={tell}>
      {cards.size ? <Text style={hqpStyles.hint}>{words.denied}</Text> : null}
      {children}
    </Denied.Provider>
  )
}

/** True when the list says it for this card. */
export function useDeniedToldOnce(denied: boolean): boolean {
  const tell = useContext(Denied)
  const id = useId()
  useEffect(() => {
    if (!tell || !denied) {
      return
    }
    tell(id, true)
    return () => tell(id, false)
  }, [tell, id, denied])
  return tell !== null
}
