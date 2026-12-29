// Custom build (hq-owner-words, T44): the journal rows one sending of the owner's words leaves — on its way,
// and why it did not arrive.
import {
  HQ_OWNER_WORDS_SOURCE,
  HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
  hqJournalTitle,
  type HqJournalEntry,
  type HqJournalInput
} from '../../shared/hq-journal'
import { journalEntryAsInput } from './hq-journal-adapters'
import { hqOwnerAnswerRow } from './hq-journal-jobs'
import { attemptKey, cardNote, type Attempt, type Sending } from './hq-owner-words-attempt'
import type { HqOwnerWordsDeps } from './hq-owner-words-types'

export function hqOwnerWordsRows({
  pulse,
  now,
  newOperationId
}: Pick<HqOwnerWordsDeps, 'pulse' | 'now' | 'newOperationId'>) {
  const attemptRow = (
    { entry, words, attempt }: Sending,
    status: 'open' | 'dropped' | 'done'
  ): HqJournalInput =>
    cardNote(entry, {
      at: now(),
      title: hqJournalTitle(`Sending the owner's words: ${words}`),
      body: words,
      status,
      source: HQ_OWNER_WORDS_SOURCE,
      dedupeKey: attemptKey(attempt)
    })

  const failuresOf = (card: string): HqJournalEntry[] =>
    pulse.list({ source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE, refId: card, status: 'open' })

  return {
    attemptRow,
    attemptsOf: (card: string): HqJournalEntry[] =>
      pulse.list({ source: HQ_OWNER_WORDS_SOURCE, refId: card }),
    /** The last try ended without knowing whether the chat has the words. */
    unsureOf: (card: string): boolean =>
      failuresOf(card).some((note) => note.dedupeKey?.endsWith(':unsure')),
    failuresClosed: (card: string): HqJournalInput[] =>
      failuresOf(card).map((row) => journalEntryAsInput(row, { status: 'done' })),
    failureRows: (
      { entry, words, attempt }: Sending,
      reason: string,
      unsure: boolean
    ): HqJournalInput[] => {
      // Why his words: the phone clears its reply once they wait for the chat.
      const said = attempt.phone ? `${reason}\nYour words: ${words}` : reason
      const note = cardNote(entry, {
        at: now(),
        title: hqJournalTitle(`Not delivered: ${reason}`),
        body: said,
        status: 'open',
        source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
        dedupeKey: `${HQ_OWNER_WORDS_UNDELIVERED_SOURCE}:${attempt.operationId}:${now()}:${
          unsure ? 'unsure' : 'sure'
        }`
      })
      const closed = pulse.getEntry(entry.id)?.status !== 'open'
      return attempt.phone && closed
        ? [
            note,
            // Why: a closed card shows no note, as when a newer report took its place.
            {
              ...hqOwnerAnswerRow(entry, `Not delivered: ${said}`, now()),
              needs: 'nobody',
              source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
              dedupeKey: `${HQ_OWNER_WORDS_UNDELIVERED_SOURCE}:${attempt.operationId}:closed`
            }
          ]
        : [note]
    },
    /** The same sending under a new id or in a chat known now; the old row gives way in one write. */
    change: (sending: Sending, fields: Partial<Attempt>): Sending => {
      const next = { ...sending, attempt: { ...sending.attempt, ...fields, row: newOperationId() } }
      pulse.record([attemptRow(sending, 'dropped'), attemptRow(next, 'open')])
      return next
    }
  }
}
