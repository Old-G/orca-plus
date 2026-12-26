// Custom build (hq-plus-ui): unsent words and a send on its way, kept per thread: the field may close and
// open again before the send settles, and must come back locked, then empty.
import { useCallback, useState, useSyncExternalStore } from 'react'

type ThreadDraft = { readonly text: string; readonly busy: boolean }

const EMPTY: ThreadDraft = { text: '', busy: false }
const drafts = new Map<string, ThreadDraft>()
const listeners = new Set<() => void>()

function change(key: string, next: Partial<ThreadDraft>): void {
  drafts.set(key, { ...(drafts.get(key) ?? EMPTY), ...next })
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useHqPlusThreadDraft(initialKey: string): ThreadDraft & {
  setText: (text: string) => void
  /** Runs one send at a time per thread; the words go once it succeeds. Null: nothing was sent. */
  send: <T extends { ok: boolean }>(deliver: (text: string) => Promise<T>) => Promise<T | null>
} {
  // Why: a handoff gives the chat a new session under an open field; its words must stay in it.
  const [key] = useState(initialKey)
  const draft = useSyncExternalStore(subscribe, () => drafts.get(key) ?? EMPTY)
  const setText = useCallback((text: string) => change(key, { text }), [key])
  const send = useCallback(
    async <T extends { ok: boolean }>(deliver: (text: string) => Promise<T>): Promise<T | null> => {
      const { text, busy } = drafts.get(key) ?? EMPTY
      if (busy || !text.trim()) {
        return null
      }
      change(key, { busy: true })
      try {
        const result = await deliver(text)
        if (result.ok) {
          change(key, { text: '' })
        }
        return result
      } finally {
        change(key, { busy: false })
      }
    },
    [key]
  )
  return { ...draft, setText, send }
}
