// Custom build (phone-admit): a phone's «Send via HQ» — a new HQ chat gets the agent's draft only while the
// phone is still paired and the draft is as it saw it, asked as the chat takes the text. Run here and not
// in the window, since only the chat host knows that moment.
import type { HqOwnerWordsDeps } from '../../hq-journal/hq-owner-words-types'
import { NotDelivered, recallWords } from '../../hq-journal/hq-owner-words-attempt'
import { hqDraftSend, isHqDraftSending } from '../../hq-today/hq-request-on-desktop'
import type { PulseDb } from '../pulse/pulse-db'
import { phoneStillHolds, type PhonePaired } from './board-phone'
import { settleAgentDraft } from './outgoing-permission-delivery'

export type PhoneDraftChats = Pick<
  HqOwnerWordsDeps,
  | 'deliver'
  | 'onlyWhile'
  | 'closeUntouched'
  | 'state'
  | 'withdraw'
  | 'standing'
  | 'newOperationId'
  | 'wait'
> & {
  /** Opens an empty, named chat in that workspace, beside the owner's work; throws with the reason. */
  openIn: (worktreeId: string, name: string) => Promise<string>
}

export type PhoneDraft = { draftId: string; worktreeId: string; prompt: string; name: string }
export type PhoneDraftResult = { ok: true } | { ok: false; message: string }

const TRIES = 2
const STATE_MS = 60_000
// Why: a cold agent may take longer than one read; past this the text is taken back.
const STATE_READS = 3
const CHANGED =
  'The card or the phone’s permission changed. Nothing was sent — open the card again.'
const NOT_TAKEN = 'The new chat did not take the text. Nothing was sent — try again.'
const UNSURE = 'The new chat may have the text. Look there before you send it again.'

const sending = new Set<string>()

/** The card's lock while a phone's text is on its way. Kept here: a window that reloads forgets its own. */
export const isPhoneDraftSending = (draftId: string): boolean => sending.has(draftId)

/** The Mac's own answer waits: settled now, the card would hide a text that still goes. */
export function refuseWhilePhoneSends(draftId: string): void {
  if (sending.has(draftId)) {
    throw new Error('Your phone is sending this card now. Look again in a minute.')
  }
}

export const isDraftSending = (draftId: string): boolean =>
  sending.has(draftId) || isHqDraftSending(draftId)

export async function sendPhoneDraft(
  db: PulseDb,
  paired: PhonePaired,
  chats: PhoneDraftChats,
  draft: PhoneDraft
): Promise<PhoneDraftResult> {
  const { draftId } = draft
  const press = hqDraftSend(draftId)
  const phone = press?.phone
  const permitted = (): boolean => !!phone && phoneStillHolds(db, phone, paired)
  // Why the press too: a window that reloaded let the card go, and its owner may send it anew.
  const holds = (): boolean => hqDraftSend(draftId) === press && permitted()
  // Why the set too: the card pressed again after a reload, its first text not yet accounted for.
  if (!holds() || sending.has(draftId)) {
    return { ok: false, message: CHANGED }
  }
  sending.add(draftId)
  try {
    const failed = await handOver(chats, draft, holds)
    if (failed) {
      return { ok: false, message: failed }
    }
    // Why also after a revoke: the chat has the text, and a draft left pending would be sent twice.
    settleAgentDraft(db, draftId, 'approved', undefined, permitted() ? phone : undefined)
    return { ok: true }
  } finally {
    sending.delete(draftId)
  }
}

/** Null once the chat has the text, else what the owner reads. */
async function handOver(
  chats: PhoneDraftChats,
  { worktreeId, prompt, name }: PhoneDraft,
  holds: () => boolean
): Promise<string | null> {
  const sessionId = await chats.openIn(worktreeId, name)
  const operationId = chats.newOperationId()
  const nothingSent = async (): Promise<string> => {
    chats.onlyWhile(operationId, null)
    await chats.closeUntouched(sessionId).catch(() => null)
    return holds() ? NOT_TAKEN : CHANGED
  }
  chats.onlyWhile(operationId, holds)
  const sent = holds() ? await chats.deliver(sessionId, prompt, operationId) : 'refused'
  if (sent === 'refused' || sent === 'unavailable') {
    return nothingSent()
  }
  // Why: only a chat someone already wrote in queues it, and a queue outlives a restart, the condition does not.
  if (await chats.withdraw(sessionId, operationId)) {
    return nothingSent()
  }
  let state = await chats.state(sessionId, operationId, STATE_MS)
  for (let read = 1; state === 'waiting' && holds() && read < STATE_READS; read += 1) {
    state = await chats.state(sessionId, operationId, STATE_MS)
  }
  if (state !== 'accepted') {
    try {
      await recallWords(chats, sessionId, operationId, true, TRIES)
    } catch (error) {
      // Why the condition stays: a text nobody can account for may still go, and only while it holds.
      return error instanceof NotDelivered && !error.unsure ? nothingSent() : UNSURE
    }
  }
  chats.onlyWhile(operationId, null)
  return null
}
