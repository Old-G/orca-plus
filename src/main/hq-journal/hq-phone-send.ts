// Custom build (hq-phone-press): a message sent from a phone reaches the chat only while that phone is
// paired. The chat may take it long after the press: it was closed, or it keeps the message in its queue.
// In memory: a restarted Orca+ no longer knows which phone a queued message came from.
import {
  HQ_JOURNAL_KIND,
  HQ_PHONE_UNSENT_SOURCE,
  hqJournalTitle,
  type HqJournalEntry,
  type HqJournalInput
} from '../../shared/hq-journal'
import { partsOf } from './hq-lead-give-back'
import type { WordsStanding } from './hq-owner-words-attempt'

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
  /** What the chat asks right before the text goes to its agent; null: nothing any more. `onHostEdit`:
   *  the owner changed the queued text on the Mac. */
  onlyWhile: (operationId: string, holds: (() => boolean) | null, onHostEdit?: () => void) => void
  standing: (sessionId: string, operationId: string) => Promise<WordsStanding>
  /** Takes a text the agent has not got out of the chat's queue. */
  withdraw: (sessionId: string, operationId: string) => Promise<boolean>
  /** The queued text as it stands, with any edits; null when the chat has none. */
  queuedText: (sessionId: string, operationId: string) => Promise<string | null>
  wait: () => Promise<void>
}

export type HqPhoneSend = {
  /** Throws once the phone is unpaired. */
  check: () => void
  /** False, with nothing sent, once the phone is unpaired. */
  deliver: (sessionId: string, prompt: string, validate?: () => void) => Promise<boolean>
  /** After the send is written down: `unsent` runs once if the unpaired phone's text did not go, with
   *  what an edit had made of it in the queue. A text changed on the Mac is the Mac's: it goes. */
  follow: (unsent: (edited: string | null) => void) => void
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
  type Sent = { sessionId: string; operationId: string; prompt: string; fromMac: boolean }
  const pending: Sent[] = []

  /** Whether the agent got it; asks until the chat can say. */
  const settled = async (sent: Sent): Promise<boolean> => {
    const { sessionId, operationId } = sent
    for (;;) {
      const now = await deps.standing(sessionId, operationId)
      if (sent.fromMac) {
        deps.onlyWhile(operationId, null)
        return true
      }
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
      const sent: Sent = { sessionId, operationId, prompt, fromMac: false }
      deps.onlyWhile(
        operationId,
        () => sent.fromMac || holds(),
        () => {
          sent.fromMac = true
        }
      )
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
          pending.push(sent)
        }
      }
    },
    follow(unsent) {
      void Promise.all(pending.map(settled))
        .then(async (got) => {
          if (!unpaired || got.includes(true)) {
            return
          }
          let edited: string | null = null
          for (const one of pending) {
            // Why after the withdrawal: no edit can come any more.
            const text = await deps.queuedText(one.sessionId, one.operationId).catch(() => null)
            // Why not an empty one: a picture alone leaves no words, and the card must say something.
            edited = text && text !== one.prompt ? text : edited
          }
          unsent(edited)
        })
        .catch((error: unknown) => console.warn('[hq-phone-send] follow failed:', error))
    }
  }
}

/** The dedupe key of the owner's own message, before its send id. */
export const HQ_OWNER_SEND_KEY = 'owner-send:'

/** What an agent may read of a thread: neither the card with an unpaired phone's words nor the message row
 *  those words were written down in before they were taken back. */
export function hqWithoutUnsentWords(entries: readonly HqJournalEntry[]): HqJournalEntry[] {
  const cards = entries.filter((entry) => entry.source === HQ_PHONE_UNSENT_SOURCE)
  const unsent = new Set(cards.map((card) => card.dedupeKey?.split(':')[1]))
  return entries.filter(
    (entry) =>
      entry.source !== HQ_PHONE_UNSENT_SOURCE &&
      !(
        entry.dedupeKey?.startsWith(HQ_OWNER_SEND_KEY) &&
        unsent.has(entry.dedupeKey.slice(HQ_OWNER_SEND_KEY.length))
      )
  )
}

/** The owner's cards with the words that did not go: the phone that wrote them can no longer show them.
 *  `edited`: the whole queued text, when the owner changed it there. */
export function hqPhoneUnsentRows(
  to: Pick<HqJournalEntry, 'workspace' | 'project' | 'address' | 'sessionId'>,
  text: string,
  edited: string | null,
  quoted: Pick<HqJournalEntry, 'title'> | null,
  operationId: string,
  at: number
): HqJournalInput[] {
  const words = edited ?? (quoted ? `> ${quoted.title}\n\n${text}` : text)
  const parts = partsOf(words)
  return parts.map(({ body }, index) => {
    const part = parts.length > 1 ? ` (${index + 1}/${parts.length})` : ''
    return {
      workspace: to.workspace,
      kind: HQ_JOURNAL_KIND.chatReport,
      at,
      project: to.project,
      address: to.address,
      sessionId: to.sessionId,
      personId: null,
      title: hqJournalTitle(`Not sent, the phone was unpaired${part}: ${text}`),
      body,
      needs: 'owner:reply',
      status: 'open',
      replyTo: null,
      refKind: 'session',
      refId: to.sessionId,
      source: HQ_PHONE_UNSENT_SOURCE,
      dedupeKey: `${HQ_PHONE_UNSENT_SOURCE}:${operationId}:${index}`
    }
  })
}
