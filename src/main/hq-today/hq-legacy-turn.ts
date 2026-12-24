import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { nativeTurnDispatch } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import type { StructuredSessionTurnOutcome } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { envelope } from '../external-conversations/external-conversation-chat'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'

// Why (Codex 20.12 P1): a retry of a turn the chat has not accepted yet must replay the same operation id.
const pendingOperations = new Map<string, string>()
const PENDING_OPERATIONS_MAX = 64

/** The operation id for one legacy send, and the read of where the chat's admission of it stands. */
export function legacyTurn(sessionId: string, prompt: string) {
  const key = `${sessionId}\0${prompt}`
  const operationId = pendingOperations.get(key) ?? mintAgentSessionOperationId(Date.now())
  return {
    operationId,
    async settle(outcome: StructuredSessionTurnOutcome) {
      let state = nativeTurnDispatch(outcome)
      if (state === 'queued' && outcome.kind === 'queued') {
        // Why: the wait throws synchronously for a chat whose journal is unloaded.
        const settled = await Promise.resolve()
          .then(() =>
            getStructuredAgentSessionHost()?.waitForSendSettlement(
              sessionId,
              outcome.queued.messageId,
              { budgetMs: 1_500 }
            )
          )
          .catch(() => undefined)
        state = nativeTurnDispatch(outcome, settled?.value)
      }
      pendingOperations.delete(key)
      if (state !== 'accepted' && state !== 'rejected') {
        pendingOperations.set(key, operationId)
        if (pendingOperations.size > PENDING_OPERATIONS_MAX) {
          pendingOperations.delete(pendingOperations.keys().next().value!)
        }
      }
      return state
    }
  }
}

/** False once the chat is gone or the owner closed it; a closed chat's lease keeps its fence. */
export function legacyChatOpen(sessionId: string) {
  const host = getStructuredAgentSessionHost()
  return (
    !host ||
    (!!host.deps.store.getRecord(sessionId)?.lease.runtimeFence &&
      !host.deps.store.isSessionExplicitlyClosed(sessionId))
  )
}

type Host = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
type ClosedTurnState = 'accepted' | 'dropped' | 'unknown'

/** Takes a draft back out of a closed chat's queue, so a reopen cannot run it after the card moved on. */
async function withdrawDraft(
  host: Host,
  sessionId: string,
  messageId: string,
  prompt: string,
  retried = false
): Promise<ClosedTurnState> {
  const fields = { messageId }
  const request = envelope(host, { sessionId }, 'agentSession.queuedMessageDelete', fields)
  const result =
    request &&
    (await host
      .queuedMessageDelete(
        { callerKey: `trusted-local:hq-slack-intake:${sessionId}` },
        { envelope: request, ...fields }
      )
      .catch(() => null))
  if (!result?.ok) {
    return 'unknown'
  }
  if (result.value.deleted || result.value.disposition === 'withdrawn') {
    return 'dropped'
  }
  return result.value.disposition === 'dispatched'
    ? providerAccepted(host, sessionId, messageId, prompt, retried)
    : 'unknown'
}

/** Why (Codex 21.12 P1): a receipt or a dispatched queue row is written before the provider accepts;
 *  the queue drain sends a draft under a new id, saved as its row's consumedAs.
 *  A reader-pool read: the closed chat's journal is unloaded, and host.journalReads would load it again. */
async function providerAccepted(
  host: Host,
  sessionId: string,
  clientMessageId: string,
  prompt: string,
  retried = false
): Promise<ClosedTurnState> {
  const read = await Promise.resolve()
    .then(async () => {
      const reads = journalSqlReads(host.deps.journalDatabase.readers, sessionId)
      const queued = await reads.queue({
        kind: 'get',
        messageId: clientMessageId,
        facts: { reopenFloor: null }
      })
      const sentAs = queued.kind === 'get' ? queued.card?.consumedAs : null
      const submission = await reads.submission(sentAs ?? clientMessageId)
      // Why (Codex 21.12 r3 P2): an edited draft keeps its id, so what it sent may not be the router's text.
      const body =
        sentAs && submission?.dispatchState === 'accepted'
          ? await reads.submissionBody(sentAs)
          : undefined
      // Codex 21.12 r5 P2: the draft a rejection returned may hold the person's text, not the request.
      const draftId =
        submission?.dispatchState === 'rejected'
          ? (submission.keptAsQueuedMessageId ?? submission.queuedMessageId)
          : undefined
      const draft = draftId
        ? await reads.queue({ kind: 'get', messageId: draftId, facts: { reopenFloor: null } })
        : undefined
      return { submission, body, sentAs, draft: draft?.kind === 'get' ? draft.card : undefined }
    })
    .catch(() => undefined)
  const submission = read?.submission
  const isPrompt = (blocks: readonly { type: string; text?: string }[] = []) =>
    blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === prompt
  if (read && submission?.dispatchState === 'accepted') {
    if (!read.sentAs) {
      return 'accepted'
    }
    if (!read.body) {
      return 'unknown'
    }
    return isPrompt(read.body.blocks) ? 'accepted' : 'dropped'
  }
  // Why (Codex 21.12 r3 P2): a rejection either kept the text as a draft, which can still run, or ended it.
  // Codex 21.12 r4 P2: a rejected drained draft goes back to the queue under its own id; retake it once.
  if (submission?.dispatchState === 'rejected') {
    const draft = submission.keptAsQueuedMessageId ?? submission.queuedMessageId
    if (!draft) {
      return 'dropped'
    }
    // A draft the person edited is theirs: leave it and move the card on.
    if (!read?.draft) {
      return 'unknown'
    }
    if (!isPrompt(read.draft.body.blocks)) {
      return 'dropped'
    }
    return retried ? 'unknown' : withdrawDraft(host, sessionId, draft, prompt, true)
  }
  return 'unknown'
}

/** Where a closed chat's pending legacy turn stands: the global receipt is the only proof of admission. */
export async function closedLegacyTurn(sessionId: string, prompt: string) {
  const host = getStructuredAgentSessionHost()
  const key = `${sessionId}\0${prompt}`
  const operationId = pendingOperations.get(key)
  if (!host || legacyChatOpen(sessionId) || !operationId) {
    return 'unknown' as const
  }
  const proof = await host.deps.store
    .readCommandReceipt({ kind: 'global' }, operationId)
    .catch(() => null)
  // Why: a second click reading the same receipt must not free the card twice.
  if (
    host !== getStructuredAgentSessionHost() ||
    pendingOperations.get(key) !== operationId ||
    !proof ||
    proof.verdict === 'unreadable'
  ) {
    return 'unknown' as const
  }
  if (proof.verdict === 'readable' && proof.receipt.status === 'accepted') {
    if (proof.receipt.sessionId !== sessionId) {
      return 'unknown' as const
    }
    const result = proof.receipt.result
    // Why: a draft queued in a closed chat runs only if it reopens; withdrawn, it never reaches the agent.
    const state =
      result.kind === 'queued-draft'
        ? await withdrawDraft(host, sessionId, result.messageId, prompt)
        : await providerAccepted(host, sessionId, operationId, prompt)
    if (state === 'unknown' || pendingOperations.get(key) !== operationId) {
      return 'unknown' as const
    }
    pendingOperations.delete(key)
    return state
  }
  pendingOperations.delete(key)
  return 'dropped' as const
}

/** The inbox rows a legacy send answers: one, or every line of a card OGE's view folded. */
export type LegacyRows = readonly { id: string; refId: string | null }[]
/** Two cards that hold one line, at least one of them a fold: a single card keeps its own replay. */
const share = (a: LegacyRows, b: LegacyRows): boolean =>
  (a.length > 1 || b.length > 1) && a.some(({ id }) => b.some((row) => row.id === id))
const sending = new Set<LegacyRows>()

/** Holds a card's lines from the press to the answer; null while another press still sends one of them. */
export async function holdingRows<T>(rows: LegacyRows = [], run: () => Promise<T>) {
  if ([...sending].some((other) => share(other, rows))) {
    return null
  }
  const held = [...rows]
  sending.add(held)
  try {
    return await run()
  } finally {
    sending.delete(held)
  }
}

export const legacyOperation = (sessionId: string, prompt: string) =>
  pendingOperations.get(`${sessionId}\0${prompt}`)

/** Whether an accepted turn carried these words: a draft edited in the queue keeps its id. */
export async function legacyTurnSaid(sessionId: string, prompt: string, operationId?: string) {
  const host = getStructuredAgentSessionHost()
  const proof =
    host && operationId
      ? await host.deps.store.readCommandReceipt({ kind: 'global' }, operationId).catch(() => null)
      : null
  const result =
    proof?.verdict === 'readable' && proof.receipt.status === 'accepted' && proof.receipt.result
  if (!host || !operationId) {
    return 'unknown' as const
  }
  const messageId = result && result.kind === 'queued-draft' ? result.messageId : operationId
  const state = result ? await providerAccepted(host, sessionId, messageId, prompt) : 'unknown'
  if (state === 'unknown') {
    // Why: the next press asks about the same turn again, not with a new one.
    pendingOperations.set(`${sessionId}\0${prompt}`, operationId)
  }
  return state
}

type PendingStart = {
  worktreeId?: string
  sessionId: string
  tabId?: string
  prompt: string
  rows?: LegacyRows
}
const pendingStarts = new Map<string, PendingStart>()

/** The new chat of a legacy start whose first turn is still pending, by the card it answers. */
export const pendingLegacyStart = {
  get: (key?: string) => (key ? pendingStarts.get(key) : undefined),
  /** Pending turns of other cards that share a line with this one: a fold that grew or fell apart. */
  sharing: (key: string | undefined, rows: LegacyRows = []) =>
    [...pendingStarts].flatMap(([other, start]) =>
      other !== key && start.rows && share(start.rows, rows)
        ? [{ key: other, start, rows: start.rows }]
        : []
    ),
  set(key: string | undefined, start: PendingStart | null) {
    if (!key) {
      return
    }
    pendingStarts.delete(key)
    if (start) {
      pendingStarts.set(key, start)
      if (pendingStarts.size > PENDING_OPERATIONS_MAX) {
        pendingStarts.delete(pendingStarts.keys().next().value!)
      }
    }
  }
}
