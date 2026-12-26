// Custom build (oge-actions): which of a folded card's messages a chat really took. A draft waiting in the
// chat's queue can be edited, and it keeps its id: the receipt alone says «taken» for a line cut out of it.
import { structuredAgentSessionMessageSendMutation } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { hqDmParts } from '../../shared/hq-dm-burst-parts'
import { quotable, readHqIntake, type HqIntake } from '../../shared/hq-slack-intake'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { messageRef } from './oge-actions'

/** Shorter words («yes») may be another message of the thread quoted in the same turn. */
const OWN_WORDS_MIN = 20

type Row = { id: string; refId: string | null }
export type TakenOf = (parts: HqIntake[]) => HqIntake[]

/** The messages an edited turn still carries: by the link, or by words no other message of the card has. */
export const partsIn =
  (text: string): TakenOf =>
  (parts) => {
    const named = new Set(text.split(/[\s()<>]+/))
    return parts.filter((part) => {
      const words = quotable(part.text).trim()
      return (
        named.has(messageRef(part)) ||
        (words.length >= OWN_WORDS_MIN &&
          text.includes(words) &&
          parts.filter((other) => quotable(other.text).includes(words)).length === 1)
      )
    })
  }

/** Whether an edited turn still has the message it was sent with, line by line, from «From:» to the end of the
 *  quote: only that tells of a line too short to look up by itself, or of a file sent without words. */
function keepsMessage(text: string, sent: string): boolean {
  const lines = sent.split('\n')
  const end = lines.lastIndexOf('"""')
  const start = lines.lastIndexOf('"""', end - 1)
  if (start === -1 || start >= end) {
    return false
  }
  const from = lines.findLastIndex((line, at) => at < start && line.startsWith('From: '))
  const said = lines.slice(from === -1 ? start : from, end + 1)
  let next = 0
  for (const line of text.split('\n')) {
    next += line === said[next] ? 1 : 0
  }
  return next === said.length
}

/** Null when what the chat took cannot be read, or it has not taken the turn. */
export async function takenBy(
  sessionId: string,
  operation: string,
  message = operation,
  /** The words the turn was sent with, where they are on record. */
  sent?: string
): Promise<TakenOf | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  try {
    const proof = await host.deps.store.readCommandReceipt({ kind: 'global' }, operation)
    if (proof.verdict === 'unreadable') {
      return null
    }
    const receipt =
      proof.verdict === 'readable' && proof.receipt.status === 'accepted' ? proof.receipt : null
    const draft = receipt?.result.kind === 'queued-draft' ? receipt.result.messageId : message
    const reads = journalSqlReads(host.deps.journalDatabase.readers, sessionId)
    const queued = await reads.queue({
      kind: 'get',
      messageId: draft,
      facts: { reopenFloor: null }
    })
    const sentAs = queued.kind === 'get' ? queued.card?.consumedAs : null
    const submission = await reads.submission(sentAs ?? draft)
    if (submission?.dispatchState !== 'accepted') {
      return null
    }
    // Never in the queue: nobody could edit it.
    if (!sentAs) {
      return (parts) => parts
    }
    const body = await reads.submissionBody(sentAs)
    if (body?.kind !== 'message' || body.role !== 'user') {
      return null
    }
    const { envelope } = structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: operation,
      expectedRuntimeFence: null,
      body,
      delivery: 'queue-if-active'
    })
    const text = body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
    return receipt?.fingerprint === envelope.payloadFingerprint ||
      (sent !== undefined && keepsMessage(text, sent))
      ? (parts) => parts
      : partsIn(text)
  } catch {
    return null
  }
}

/** The rows whose every message the chat took; one it got in part stays with the owner. */
export async function rowsTaken<T extends Row>(
  rows: readonly T[],
  sessionId: string,
  operation: string | undefined
): Promise<T[] | null> {
  const of = operation ? await takenBy(sessionId, operation) : null
  if (!of) {
    return null
  }
  const cards = rows.map((row) => {
    const intake = readHqIntake(row.refId)
    return { row, parts: intake ? hqDmParts(intake) : [] }
  })
  const took = new Set(of(cards.flatMap(({ parts }) => parts)))
  return cards.flatMap(({ row, parts }) =>
    parts.length > 0 && parts.every((part) => took.has(part)) ? [row] : []
  )
}
