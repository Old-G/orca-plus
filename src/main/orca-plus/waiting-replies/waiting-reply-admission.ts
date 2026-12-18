import { createHash } from 'node:crypto'
import type { PulseWaiting } from '../../../shared/pulse-types'
import type { CommandReceiptRead } from '../../native-chat/agent-session-journal/writing/command-receipt-table'

export const WAITING_REPLY_SENDER = 'hq-waiting-replies'

/** A handoff, a different prompt or a restart must still find the same global admission. */
export function waitingReplyOperationId(waiting: PulseWaiting): string {
  const key = JSON.stringify([WAITING_REPLY_SENDER, waiting.id, waiting.replyTs])
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 32)
  return `${String(waiting.repliedAt).padStart(13, '0')}-${digest}`
}

/** False permits recovery. An unverifiable receipt or stale address leaves the answer pending. */
export type WaitingReceipt = false | { sessionId: string } | null
export type WaitingAdmission = true | WaitingReceipt

export async function readWaitingReplyReceipt(
  waiting: PulseWaiting,
  read: (operationId: string) => Promise<CommandReceiptRead>
): Promise<WaitingReceipt> {
  if (!waiting.replyTs || waiting.repliedAt === null) {
    return null
  }
  const id = waitingReplyOperationId(waiting)
  const result = await read(id).catch(() => null)
  if (result?.verdict === 'absent') {
    return false
  }
  if (result?.verdict !== 'readable') {
    return null
  }
  const { receipt } = result
  return receipt.operationId === id &&
    receipt.status === 'accepted' &&
    receipt.method === 'agentSession.send' &&
    receipt.callerKey === `trusted-local:${WAITING_REPLY_SENDER}:${receipt.sessionId}` &&
    (receipt.result.kind === 'journal-row' ||
      (receipt.result.kind === 'queued-draft' && receipt.result.messageId === id))
    ? { sessionId: receipt.sessionId }
    : null
}

export async function admitWaitingReply(
  waiting: PulseWaiting,
  valid: () => boolean,
  read: (operationId: string) => Promise<CommandReceiptRead>,
  send: (operationId: string, validate: () => void) => Promise<boolean>
): Promise<WaitingAdmission> {
  if (!valid()) {
    return null
  }
  const prior = await readWaitingReplyReceipt(waiting, read)
  if (prior !== false) {
    return valid() ? prior : null
  }
  const id = waitingReplyOperationId(waiting)
  const changed = new Error('The waiting or its delivery address changed before admission.')
  const validate = () => {
    if (!valid()) {
      throw changed
    }
  }
  try {
    validate()
    if (await send(id, validate)) {
      return true
    }
  } catch (error) {
    if (error === changed) {
      return null
    }
    throw error
  }
  // A racing admission to another chat can surface as an operation conflict.
  const raced = await readWaitingReplyReceipt(waiting, read)
  return raced === false && !valid() ? null : raced
}
