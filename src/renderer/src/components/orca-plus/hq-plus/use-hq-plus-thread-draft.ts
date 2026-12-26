// Custom build (hq-plus-ui): unsent words and a send on its way, kept per thread: the field may close and
// open again before the send settles, and must come back locked, then empty.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import {
  hqPlusDraftFollowed,
  hqPlusDraftMoved,
  hqPlusDraftTyped,
  hqPlusQuestionIds,
  type HqPlusReplyDraft
} from '../../../../../shared/hq-plus-question'

type ThreadDraft = HqPlusReplyDraft & { readonly busy: boolean }

const EMPTY: ThreadDraft = { text: '', ids: [], busy: false }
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

export function useHqPlusThreadDraft(
  initialKey: string,
  /** What the chat asks now; the words stay with the question they were begun under. */
  question: HqPlusCard | null = null
): ThreadDraft & {
  setText: (text: string) => void
  /** The chat asks something else now: nothing goes until the owner says these words are for it. */
  moved: boolean
  adopt: () => void
  /** Runs one send at a time per thread; the words go once it succeeds. Null: nothing was sent. */
  send: <T extends { ok: boolean }>(deliver: (text: string) => Promise<T>) => Promise<T | null>
} {
  // Why: a handoff gives the chat a new session under an open field; its words must stay in it.
  const [key] = useState(initialKey)
  const draft = useSyncExternalStore(subscribe, () => drafts.get(key) ?? EMPTY)
  const now = hqPlusQuestionIds(question)
  useEffect(() => {
    // Why the kept one: another view of it may have moved on since this draw.
    const kept = drafts.get(key) ?? EMPTY
    const followed = hqPlusDraftFollowed(kept, now)
    if (followed !== kept) {
      change(key, { ids: followed.ids })
    }
  })
  const setText = (text: string): void =>
    change(key, hqPlusDraftTyped(drafts.get(key) ?? EMPTY, text, now))
  const adopt = (): void => change(key, { ids: now })
  const send = async <T extends { ok: boolean }>(
    deliver: (text: string) => Promise<T>
  ): Promise<T | null> => {
    const kept = drafts.get(key) ?? EMPTY
    if (kept.busy || !kept.text.trim() || hqPlusDraftMoved(kept, now)) {
      return null
    }
    change(key, { busy: true })
    try {
      const result = await deliver(kept.text)
      if (result.ok) {
        change(key, { text: '', ids: [] })
      }
      return result
    } finally {
      change(key, { busy: false })
    }
  }
  return { ...draft, moved: !draft.busy && hqPlusDraftMoved(draft, now), adopt, setText, send }
}
