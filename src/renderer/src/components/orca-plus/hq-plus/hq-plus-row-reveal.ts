// Custom build (T6, owner 03.12): the picked chat row the list already brought into view. A row the
// list remounts — a new chat appeared and regrouped it, «By work» moved it under a tree — does not
// scroll the list again; only opening the list, or a chat opened from elsewhere, does.
import { createContext } from 'react'

export type HqPlusRowReveal = { current: string | null }

export const HqPlusRowRevealContext = createContext<HqPlusRowReveal | null>(null)

/** True when the row should scroll itself into view as it mounts picked; remembers it either way. */
export function hqPlusRevealOnMount(reveal: HqPlusRowReveal | null, key: string): boolean {
  if (!reveal) {
    return true
  }
  const seen = reveal.current === key
  reveal.current = key
  return !seen
}
