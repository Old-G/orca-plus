// Custom build (hq-owner-words, T44): the owner's words on a card no chat asked — a background job's
// question, a script's go-ahead request — reach one chat that carries them out. Saved in the journal before
// anything starts, sent under one operation id, taken up again after a restart; the card settles only once
// the chat took them, else it stays open and says why. No electron import: the headless host loads this too.
import {
  HQ_JOURNAL_KIND,
  HQ_OWNER_WORDS_SOURCE,
  HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
  hqJournalTitle,
  type HqJournalEntry,
  type HqJournalInput
} from '../../shared/hq-journal'
import {
  attemptKey,
  cardNote,
  hqOwnerWordsChatName,
  hqOwnerWordsPrompt,
  isHqCardButton,
  readAttempt,
  takesHqOwnerWords,
  type Attempt,
  type HqOwnerDecision,
  type Sending
} from './hq-owner-words-attempt'
import type {
  HqOwnerWordsDeps,
  HqOwnerWordsResult,
  HqOwnerWordsService
} from './hq-owner-words-types'
import { journalEntryAsInput } from './hq-journal-adapters'
import {
  HQ_JOB_REPLY_SOURCE,
  hqJobReplyRows,
  hqOwnerAnswerRow,
  hqOwnerAnswerWords
} from './hq-journal-jobs'

const TRIES = 2
// Why: right after a start the chats are still coming back.
const TRIES_AFTER_START = 6
const LIVE_STATE_MS = 2_000
const NEW_STATE_MS = 60_000
// Why: a cold agent may take longer than one read; past this the owner is told.
const NEW_STATE_READS = 3

class NotDelivered extends Error {
  /** `unsure`: the chat may have the words, so only the same operation id is safe to send again. */
  constructor(
    message: string,
    readonly unsure = false
  ) {
    super(message)
  }
}

export function createHqOwnerWords(deps: HqOwnerWordsDeps): HqOwnerWordsService {
  const { pulse } = deps
  const underWay = new Map<
    string,
    { words: string; outcome: HqOwnerDecision | null; done: Promise<HqOwnerWordsResult> }
  >()
  // Why a line per job: its next card's words go to the chat the last ones opened.
  const lines = new Map<string, Promise<unknown>>()

  const attemptRow = (
    { entry, words, attempt }: Sending,
    status: 'open' | 'dropped' | 'done'
  ): HqJournalInput =>
    cardNote(entry, {
      at: deps.now(),
      title: hqJournalTitle(`Sending the owner's words: ${words}`),
      body: words,
      status,
      source: HQ_OWNER_WORDS_SOURCE,
      dedupeKey: attemptKey(attempt)
    })

  const attemptsOf = (card: string): HqJournalEntry[] =>
    pulse.list({ source: HQ_OWNER_WORDS_SOURCE, refId: card })

  const failuresOf = (card: string): HqJournalEntry[] =>
    pulse.list({ source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE, refId: card, status: 'open' })

  const failuresClosed = (card: string): HqJournalInput[] =>
    failuresOf(card).map((row) => journalEntryAsInput(row, { status: 'done' }))

  /** The same sending under a new id or in a chat known now; the old row gives way in one write. */
  const change = (sending: Sending, fields: Partial<Attempt>): Sending => {
    const next = {
      ...sending,
      attempt: { ...sending.attempt, ...fields, row: deps.newOperationId() }
    }
    pulse.record([attemptRow(sending, 'dropped'), attemptRow(next, 'open')])
    return next
  }

  const live = (sessionId: string | null | undefined): string | null => {
    const now = sessionId ? deps.successor(sessionId) : null
    const tabs = deps.openTabs()
    // Why unread tabs count as open: a second chat for one errand is worse than a tab brought back.
    return now && (!tabs || tabs.has(now)) && deps.canStart(now) ? now : null
  }

  /** The chat that took the owner's last words on this job's cards. */
  const lastChatOf = (entry: HqJournalEntry): string | null =>
    entry.address && entry.kind === HQ_JOURNAL_KIND.jobReport
      ? live(
          pulse
            .list({ source: HQ_JOB_REPLY_SOURCE, address: entry.address })
            .find((answer) => answer.sessionId)?.sessionId
        )
      : null

  const plan = (
    entry: HqJournalEntry,
    text: string,
    outcome: HqOwnerDecision | null,
    chat: string | undefined
  ): Attempt => {
    const last = attemptsOf(entry.id)[0]
    const tried = readAttempt(last)
    const unsure = failuresOf(entry.id).some((note) => note.dedupeKey?.endsWith(':unsure'))
    if (tried?.sessionId && unsure && last?.body === text && tried.outcome === outcome) {
      return { ...tried, row: deps.newOperationId() }
    }
    const row = deps.newOperationId()
    const fresh = { card: entry.id, operationId: deps.newOperationId(), outcome, row }
    const again = live(tried?.sessionId)
    if (tried && again) {
      return { ...fresh, mode: tried.mode, sessionId: again }
    }
    const known = live(chat) ?? lastChatOf(entry)
    return { ...fresh, mode: known ? 'live' : 'new', sessionId: known }
  }

  /** Until the chat has the words; throws NotDelivered with what the owner reads on the card. */
  const send = async (
    start: Sending,
    tries: number,
    track: (sending: Sending) => void
  ): Promise<Sending & { sessionId: string }> => {
    let sending = start
    let unsure = start.doubtful
    const moved = (fields: Partial<Attempt>): void => {
      sending = change(sending, fields)
      track(sending)
    }
    // Why again here: the job's card before this one may have opened a chat meanwhile.
    const known = sending.attempt.sessionId ? null : lastChatOf(sending.entry)
    if (known) {
      moved({ sessionId: known, mode: 'live' })
    }
    for (let left = tries; left > 0; left -= 1) {
      if (left < tries) {
        await deps.wait()
      }
      if (!sending.attempt.sessionId) {
        moved({
          sessionId: await deps.open(sending.entry.project, hqOwnerWordsChatName(sending.entry))
        })
      }
      const { sessionId, operationId, mode, outcome } = sending.attempt
      if (!sessionId) {
        break
      }
      const prompt = hqOwnerWordsPrompt(sending.entry, sending.words, outcome)
      const sent = await deps.deliver(sessionId, prompt, operationId)
      if (sent === 'unavailable') {
        continue
      }
      const budget = mode === 'live' ? LIVE_STATE_MS : NEW_STATE_MS
      let state = await deps.state(sessionId, operationId, budget)
      for (
        let read = 1;
        state === 'waiting' && mode === 'new' && read < NEW_STATE_READS;
        read += 1
      ) {
        state = await deps.state(sessionId, operationId, budget)
      }
      // Why only a chat that worked before: it takes its queue when its turn ends; a new one must start.
      if (state === 'accepted' || (state === 'waiting' && mode === 'live')) {
        return { ...sending, sessionId }
      }
      if (state === 'held' || state === 'waiting') {
        const out = await deps.withdraw(sessionId, operationId)
        if (!out) {
          state = await deps.state(sessionId, operationId, LIVE_STATE_MS)
          if (state === 'accepted') {
            return { ...sending, sessionId }
          }
        }
        throw new NotDelivered(
          mode === 'live'
            ? 'The chat is stopped and does not take messages. Continue it, then send again.'
            : 'The new chat was opened, but its agent did not start. Send again.',
          !out
        )
      }
      if (sent === 'refused') {
        // Why a new id: the host never admitted this one, and an id too old is refused for good.
        moved({ operationId: deps.newOperationId() })
        unsure = false
        continue
      }
      if (state === 'rejected') {
        throw new NotDelivered('The chat refused the message. Send again.')
      }
      unsure = true
    }
    throw new NotDelivered('The chat did not confirm it got your words. Send again.', unsure)
  }

  const carry = async (first: Sending, tries: number): Promise<HqOwnerWordsResult> => {
    let sending = first
    try {
      const taken = await send(first, tries, (next) => {
        sending = next
      })
      const { entry, words, attempt, sessionId } = taken
      if (attempt.outcome && entry.refId) {
        deps.decide(entry.refId, attempt.outcome)
      }
      const delivered = { sessionId, operationId: attempt.operationId }
      const recorded = pulse.record([
        ...(entry.kind === HQ_JOURNAL_KIND.jobReport
          ? hqJobReplyRows(entry, words, deps.now(), delivered)
          : [hqOwnerAnswerRow(entry, words, deps.now(), delivered)]),
        attemptRow(taken, 'done'),
        ...failuresClosed(entry.id)
      ])
      return {
        address: entry.address,
        recorded,
        chat: { sessionId, name: deps.name(sessionId), started: attempt.mode === 'new' }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const { entry, attempt } = sending
      pulse.record([
        attemptRow(sending, 'dropped'),
        ...failuresClosed(entry.id),
        cardNote(entry, {
          at: deps.now(),
          title: hqJournalTitle(`Not delivered: ${reason}`),
          body: reason,
          status: 'open',
          source: HQ_OWNER_WORDS_UNDELIVERED_SOURCE,
          dedupeKey: `${HQ_OWNER_WORDS_UNDELIVERED_SOURCE}:${attempt.operationId}:${deps.now()}:${
            error instanceof NotDelivered && !error.unsure ? 'sure' : 'unsure'
          }`
        })
      ])
      throw new Error(`Not delivered: ${reason}`)
    }
  }

  const start = (sending: Sending, tries: number): Promise<HqOwnerWordsResult> => {
    const { entry, words } = sending
    const line = entry.address ?? entry.id
    const done = (lines.get(line) ?? Promise.resolve())
      .catch(() => null)
      .then(() => carry(sending, tries))
      .finally(() => {
        underWay.delete(entry.id)
        if (lines.get(line) === done) {
          lines.delete(line)
        }
      })
    lines.set(line, done)
    underWay.set(entry.id, { words, outcome: sending.attempt.outcome, done })
    return done
  }

  const takeUp = (row: HqJournalEntry): void => {
    const attempt = readAttempt(row)
    const entry = attempt ? pulse.getEntry(attempt.card) : null
    if (!attempt || !entry || !row.body) {
      pulse.record([journalEntryAsInput(row, { status: 'dropped' })])
    } else if (!underWay.has(entry.id)) {
      start({ entry, words: row.body, attempt, doubtful: true }, TRIES_AFTER_START).catch(
        (error: unknown) => console.warn('[hq-owner-words] not delivered after a start:', error)
      )
    }
  }

  return {
    async answer({ entryId, text, outcome, chat }) {
      const entry = pulse.getEntry(entryId)
      if (!entry) {
        throw new Error(`No journal entry ${entryId}.`)
      }
      if (!takesHqOwnerWords(entry)) {
        throw new Error(`${entry.id} is not a background job's report or a request no chat made.`)
      }
      const words = text.trim()
      const decision = outcome ?? null
      const job = entry.kind === HQ_JOURNAL_KIND.jobReport
      if (!underWay.has(entry.id)) {
        // Why: pressed before the start took up the last run's answer.
        attemptsOf(entry.id)
          .filter((row) => row.status === 'open')
          .forEach(takeUp)
      }
      const running = underWay.get(entry.id)
      if (running) {
        if (running.words === words && running.outcome === decision) {
          return running.done
        }
        throw new Error('Your earlier answer to this card is still on its way.')
      }
      if (job && isHqCardButton(entry, words)) {
        const recorded = pulse.record([
          ...hqJobReplyRows(entry, words, deps.now()),
          ...failuresClosed(entry.id)
        ])
        return { address: entry.address, recorded }
      }
      const given = pulse
        .list({ source: HQ_JOB_REPLY_SOURCE, refId: entry.id })
        .find((row) => row.sessionId && hqOwnerAnswerWords(row) === words)
      if (given?.sessionId && (job || !decision || entry.status !== 'open')) {
        return {
          address: entry.address,
          recorded: { added: 0, settled: 0, moved: 0 },
          chat: { sessionId: given.sessionId, name: deps.name(given.sessionId), started: false }
        }
      }
      if (entry.status !== 'open') {
        throw new Error('This card is already answered.')
      }
      const attempt = plan(entry, words, decision, chat)
      const doubtful = attemptsOf(entry.id).some(
        (row) => readAttempt(row)?.operationId === attempt.operationId
      )
      const sending = { entry, words, attempt, doubtful }
      // Why before the launch: a quit while the chat starts must not lose his words.
      pulse.record([attemptRow(sending, 'open'), ...failuresClosed(entry.id)])
      return start(sending, TRIES)
    },
    resume() {
      pulse.list({ source: HQ_OWNER_WORDS_SOURCE, status: 'open' }).forEach(takeUp)
    }
  }
}

let provided: HqOwnerWordsService | null = null

export function provideHqOwnerWords(service: HqOwnerWordsService | null): void {
  provided = service
}

export function getHqOwnerWords(): HqOwnerWordsService | null {
  return provided
}

let decideDraft: HqOwnerWordsDeps['decide'] | null = null

/** The Approve gate keeps the drafts; it hands over how one is decided. */
export function provideHqOwnerWordsDecide(decide: HqOwnerWordsDeps['decide']): void {
  decideDraft = decide
}

export function decideHqOwnerWordsDraft(draftId: string, outcome: HqOwnerDecision): void {
  if (!decideDraft) {
    throw new Error('This Orca cannot decide the request.')
  }
  decideDraft(draftId, outcome)
}
