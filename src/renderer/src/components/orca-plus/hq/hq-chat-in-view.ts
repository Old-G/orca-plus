// Custom build (chat-kept-while-shown, owner 10.12: a chat he read in HQ closed under him 20 s after its
// handoff): the chats HQ has on screen now — counted while their body is mounted, so a chat Router, Take, a
// card or a folded Map panel covers is not. The window reports them to main with its pane and sidebar chats.
import { useEffect } from 'react'

const mounted = new Map<string, number>()
const listeners = new Set<() => void>()
let snapshot = ''

function changed(): void {
  const next = [...mounted.keys()].sort().join('\n')
  if (next === snapshot) {
    return
  }
  snapshot = next
  for (const listener of listeners) {
    listener()
  }
}

/** Marks the tab in view until the returned release runs. */
export function markHqChatInView(tabId: string): () => void {
  mounted.set(tabId, (mounted.get(tabId) ?? 0) + 1)
  changed()
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const left = (mounted.get(tabId) ?? 1) - 1
    if (left > 0) {
      mounted.set(tabId, left)
    } else {
      mounted.delete(tabId)
    }
    changed()
  }
}

/** The tabs in view, sorted, one per line; a stable string for useSyncExternalStore. */
export function hqChatsInView(): string {
  return snapshot
}

export function subscribeHqChatsInView(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Rendered beside a chat's body in HQ: the chat counts as in view while it is mounted. */
export function HqChatInView({ tabId }: { tabId: string }): null {
  useEffect(() => markHqChatInView(tabId), [tabId])
  return null
}
