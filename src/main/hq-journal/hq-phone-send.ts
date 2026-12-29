// Custom build (hq-phone-press): a message sent from a phone reaches the chat only while that phone is
// paired. The chat may take it long after the press: it was closed, or it keeps the message in its queue.
// In memory: a restarted Orca+ no longer knows which phone a queued message came from.
import {
  HQ_JOURNAL_KIND,
  hqJournalTitle,
  type HqJournalEntry,
  type HqJournalInput
} from '../../shared/hq-journal'
import type { WordsStanding } from './hq-owner-words-attempt'

export const HQ_PHONE_UNSENT_SOURCE = 'phone-unsent'
const UNPAIRED = 'This phone is no longer paired with the Mac. Nothing was sent.'

export type HqPhoneSendDeps = {
  newOperationId: () => string
  /** True once the chat took the turn, sent or queued. */
  deliver: (
    sessionId: string,
    prompt: string,
    validate: () => void,
    operationId: string
  ) => Promise<boolean>
  /** What the chat asks right before the text goes to its agent; null: nothing any more. */
  onlyWhile: (operationId: string, holds: (() => boolean) | null) => void
  standing: (sessionId: string, operationId: string) => Promise<WordsStanding>
  /** Takes a text the agent has not got out of the chat's queue. */
  withdraw: (sessionId: string, operationId: string) => Promise<boolean>
  wait: () => Promise<void>
}

export type HqPhoneSend = {
  /** Throws once the phone is unpaired. */
  check: () => void
  /** False, with nothing sent, once the phone is unpaired. */
  deliver: (sessionId: string, prompt: string, validate?: () => void) => Promise<boolean>
  /** After the send is written down: `unsent` runs once if the unpaired phone's text did not go. */
  follow: (unsent: () => void) => void
}

export function createHqPhoneSend(deps: HqPhoneSendDeps, stillPaired: () => boolean): HqPhoneSend {
  // Why kept: a text once refused is taken out of the queue, so it may not count as allowed again.
  let unpaired = false
  const holds = (): boolean => {
    unpaired ||= !stillPaired()
    return !unpaired
  }
  const check = (): void => {
    if (!holds()) {
      throw new Error(UNPAIRED)
    }
  }
  const pending: { sessionId: string; operationId: string }[] = []

  /** Whether the agent got it; asks until the chat can say. */
  const settled = async (sessionId: string, operationId: string): Promise<boolean> => {
    for (;;) {
      const now = await deps.standing(sessionId, operationId)
      const out =
        now === 'none' ||
        (now !== 'accepted' && !holds() && (await deps.withdraw(sessionId, operationId)))
      if (out || now === 'accepted') {
        deps.onlyWhile(operationId, null)
        return !out
      }
      await deps.wait()
    }
  }

  return {
    check,
    async deliver(sessionId, prompt, validate) {
      const operationId = deps.newOperationId()
      let refused = false
      let lapsed = false
      deps.onlyWhile(operationId, holds)
      const admit = (): void => {
        refused = true
        validate?.()
        lapsed = !holds()
        check()
        refused = false
      }
      let taken = false
      try {
        taken = await deps.deliver(sessionId, prompt, admit, operationId)
        return taken
      } catch (error) {
        if (lapsed) {
          return false
        }
        throw error
      } finally {
        // Why: a chat that failed after it was asked may have the text in its queue all the same.
        if (refused || (!taken && (await deps.standing(sessionId, operationId)) === 'none')) {
          deps.onlyWhile(operationId, null)
        } else {
          pending.push({ sessionId, operationId })
        }
      }
    },
    follow(unsent) {
      void Promise.all(pending.map((one) => settled(one.sessionId, one.operationId)))
        .then((got) => {
          if (unpaired && !got.includes(true)) {
            unsent()
          }
        })
        .catch((error: unknown) => console.warn('[hq-phone-send] follow failed:', error))
    }
  }
}

/** The owner's card with the words that did not go: the phone that wrote them can no longer show it. */
export function hqPhoneUnsentRow(
  to: Pick<HqJournalEntry, 'workspace' | 'project' | 'address' | 'sessionId'>,
  text: string,
  quoted: Pick<HqJournalEntry, 'title'> | null,
  operationId: string,
  at: number
): HqJournalInput {
  return {
    workspace: to.workspace,
    kind: HQ_JOURNAL_KIND.chatReport,
    at,
    project: to.project,
    address: to.address,
    sessionId: to.sessionId,
    personId: null,
    title: hqJournalTitle(`Not sent, the phone was unpaired: ${text}`),
    body: quoted ? `> ${quoted.title}\n\n${text}` : text,
    needs: 'owner:reply',
    status: 'open',
    replyTo: null,
    refKind: 'session',
    refId: to.sessionId,
    source: HQ_PHONE_UNSENT_SOURCE,
    dedupeKey: `${HQ_PHONE_UNSENT_SOURCE}:${operationId}`
  }
}
