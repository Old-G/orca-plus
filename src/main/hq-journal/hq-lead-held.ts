// Custom build (hq-lead-batch): the messages held for one Lead, as the queue keeps and saves them.
/** The Lead's folder was removed from Orca, or no open chat took the messages. */
export type HqLeadReturnReason = 'folder-gone' | 'not-taken'

export type HqLeadHeld = {
  /** The Lead's thread, the batch's key: a handoff's new chat takes it over, and the batch with it. */
  address: string
  /** The chat the first message was for; the batch goes there when no chat holds the thread. */
  sessionId: string
  /** Each message as it would have been delivered alone. */
  prompts: string[]
  /** Custom build (T38): the chat each prompt came from, in their order; absent in older files. */
  senders?: (string | null)[]
  since: number
  dueAt: number
  /** HL1: the chat this part of a batch is for, once its messages go to different chats. */
  part?: string
  /** Deliveries that failed so far. */
  tries: number
  /** LB1: on its way back to its senders, and why; some may have it already, so no Lead gets it. */
  returning?: HqLeadReturnReason
}

export function parseHqLeadHeld(text: string): HqLeadHeld[] {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(value)) {
    return []
  }
  return value
    .filter(
      (item): item is HqLeadHeld =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.sessionId === 'string' &&
        typeof item.address === 'string' &&
        Array.isArray(item.prompts) &&
        item.prompts.length > 0 &&
        item.prompts.every((prompt: unknown) => typeof prompt === 'string') &&
        typeof item.since === 'number' &&
        typeof item.dueAt === 'number'
    )
    .map(({ senders, returning, ...item }) => ({
      ...item,
      ...(isSendersOf(senders, item.prompts) ? { senders } : {}),
      ...(returning === 'folder-gone' || returning === 'not-taken' ? { returning } : {}),
      tries: typeof item.tries === 'number' ? item.tries : 0
    }))
}

function isSendersOf(value: unknown, prompts: string[]): value is (string | null)[] {
  return (
    Array.isArray(value) &&
    value.length === prompts.length &&
    value.every((sender) => sender === null || typeof sender === 'string')
  )
}

/** One sender per prompt, null for those held by an older Orca+. */
export function sendersOf(held: HqLeadHeld): (string | null)[] {
  return held.senders ?? held.prompts.map(() => null)
}
