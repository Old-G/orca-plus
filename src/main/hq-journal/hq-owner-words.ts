// Custom build (hq-owner-words, T44): the owner's words on a card no chat asked — a background job's
// question, a script's go-ahead request — reach one chat that carries them out. Saved in the journal before
// anything starts, sent under one operation id, taken up again after a restart; the card settles only once
// the chat took them, else it stays open and says why. No electron import: the headless host loads this too.
import {
  HQ_JOURNAL_KIND,
  HQ_OWNER_WORDS_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import {
  NotDelivered,
  hqOwnerWordsChatName,
  hqOwnerWordsPrompt,
  isHqCardButton,
  readAttempt,
  letGo,
  recallWords,
  stateAfterSend,
  takeBack,
  takesHqOwnerWords,
  type Attempt,
  type HqOwnerDecision,
  type Sending
} from './hq-owner-words-attempt'
import { hqOwnerWordsRows } from './hq-owner-words-rows'
import type {
  HqOwnerWordsDeps,
  HqOwnerWordsResult,
  HqOwnerWordsService
} from './hq-owner-words-types'
import { journalEntryAsInput } from './hq-journal-adapters'
import { HQ_JOB_REPLY_SOURCE, hqJobReplyRows, hqOwnerAnswerRow } from './hq-journal-jobs'

const TRIES = 2
// Why: right after a start the chats are still coming back.
const TRIES_AFTER_START = 6
const IN_QUEUE = 'The chat is busy. It takes your words when its turn ends.'

export function createHqOwnerWords(deps: HqOwnerWordsDeps): HqOwnerWordsService {
  const { pulse } = deps
  const { attemptRow, attemptsOf, unsureOf, failuresClosed, failureRow, change } =
    hqOwnerWordsRows(deps)
  const underWay = new Map<
    string,
    {
      words: string
      outcome: HqOwnerDecision | null
      done: Promise<HqOwnerWordsResult>
      /** Resolves once a phone's words wait in a busy chat's queue. */
      waits: Promise<void>
      line: string
      /** The chat whose queue that is. */
      chat: string | null
    }
  >()
  // Why a line per job: its next card's words go to the chat the last ones opened.
  const lines = new Map<string, Promise<unknown>>()

  const live = (sessionId: string | null | undefined): string | null => {
    const now = sessionId ? deps.successor(sessionId) : null
    const tabs = deps.openTabs()
    // Why unread tabs count as open: a second chat for one errand is worse than a tab brought back.
    return now && (!tabs || tabs.has(now)) && deps.canStart(now) ? now : null
  }

  /** The chat that took the owner's last words on this job's cards, or has them in its queue. */
  const lastChatOf = (entry: HqJournalEntry): string | null =>
    entry.address && entry.kind === HQ_JOURNAL_KIND.jobReport
      ? (live(
          [...underWay.values()].findLast((run) => run.line === entry.address && run.chat)?.chat
        ) ??
        live(
          pulse
            .list({ source: HQ_JOB_REPLY_SOURCE, address: entry.address })
            .find((answer) => answer.sessionId)?.sessionId
        ))
      : null

  const plan = (
    entry: HqJournalEntry,
    text: string,
    outcome: HqOwnerDecision | null,
    chat: string | undefined
  ): Attempt => {
    const last = attemptsOf(entry.id)[0]
    const tried = readAttempt(last)
    if (
      tried?.sessionId &&
      unsureOf(entry.id) &&
      last?.body === text &&
      tried.outcome === outcome
    ) {
      return { ...tried, row: deps.newOperationId() }
    }
    const row = deps.newOperationId()
    const fresh = { card: entry.id, operationId: deps.newOperationId(), outcome, row }
    const again = live(tried?.sessionId)
    if (tried && again) {
      // Why: a chat that took his words once is at work, maybe busy; it is not waited for as a new one.
      return { ...fresh, mode: last?.status === 'done' ? 'live' : tried.mode, sessionId: again }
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
        // Why saved at once: a quit before the chat is ready must find it, not open a second one.
        moved({ sessionId: await deps.open(sending.entry.project) })
      }
      const { sessionId, operationId, mode, outcome, phone } = sending.attempt
      if (!sessionId) {
        break
      }
      if (mode === 'new') {
        await deps.prepare(sessionId, hqOwnerWordsChatName(sending.entry))
      }
      const prompt = hqOwnerWordsPrompt(sending.entry, sending.words, outcome)
      const draftId = sending.entry.refId ?? ''
      const holds = phone ? () => deps.phoneHolds(phone, draftId) : null
      if (holds && !holds()) {
        await recallWords(deps, sessionId, operationId, unsure, tries)
        return { ...sending, sessionId }
      }
      deps.onlyWhile(operationId, holds)
      const sent = await deps.deliver(sessionId, prompt, operationId)
      if (sent === 'unavailable') {
        continue
      }
      if (sent === 'refused') {
        deps.onlyWhile(operationId, null)
        // Why a new id: this one is proven to have brought nothing, and one too old is refused for good.
        moved({ operationId: deps.newOperationId() })
        unsure = false
        continue
      }
      const state = await stateAfterSend(deps, sending, sessionId, holds)
      // Why only a chat that worked before: it takes its queue when its turn ends; a new one must start.
      if (state === 'accepted' || (!holds && state === 'waiting' && mode === 'live')) {
        return { ...sending, sessionId }
      }
      if (holds && !holds()) {
        await recallWords(deps, sessionId, operationId, true, tries)
        return { ...sending, sessionId }
      }
      if (state === 'held' || state === 'waiting') {
        const back = await takeBack(deps, sessionId, operationId)
        if (back === 'accepted') {
          return { ...sending, sessionId }
        }
        throw new NotDelivered(
          mode === 'live'
            ? 'The chat is stopped and does not take messages. Continue it, then send again.'
            : 'The new chat was opened, but its agent did not start. Send again.',
          back === 'unsure'
        )
      }
      if (state === 'rejected') {
        throw new NotDelivered('The chat refused the message. Send again.')
      }
      unsure = true
    }
    throw new NotDelivered(
      unsure
        ? 'The chat did not confirm it got your words. Send again.'
        : 'The chat did not take your words. Send again.',
      unsure
    )
  }

  const carry = async (first: Sending, tries: number): Promise<HqOwnerWordsResult> => {
    let sending = first
    let result: HqOwnerWordsResult
    let decided: 'done' | 'dropped' | null = null
    try {
      const taken = await send(first, tries, (next) => {
        sending = next
      })
      deps.onlyWhile(taken.attempt.operationId, null)
      const { entry, words, attempt, sessionId } = taken
      if (attempt.outcome && entry.refId) {
        decided = deps.decide(entry.refId, attempt.outcome)
      }
      const delivered = { sessionId, operationId: attempt.operationId }
      const recorded = pulse.record([
        ...(entry.kind === HQ_JOURNAL_KIND.jobReport
          ? hqJobReplyRows(entry, words, deps.now(), delivered)
          : [
              hqOwnerAnswerRow(entry, words, deps.now(), delivered),
              // Why here: until the draft's own sync closes it, a second press would send again.
              ...(decided ? [journalEntryAsInput(entry, { status: decided })] : [])
            ]),
        attemptRow(taken, 'done'),
        ...failuresClosed(entry.id)
      ])
      result = {
        address: entry.address,
        recorded,
        chat: { sessionId, name: deps.name(sessionId), started: attempt.mode === 'new' }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const unsure = !(error instanceof NotDelivered) || error.unsure
      pulse.record([
        attemptRow(sending, 'dropped'),
        ...failuresClosed(sending.entry.id),
        failureRow(sending, reason, unsure)
      ])
      await letGo(deps, sending.attempt, error)
      throw new Error(`Not delivered: ${reason}`)
    }
    const { outcome } = sending.attempt
    if (decided && decided !== (outcome === 'rejected' ? 'dropped' : 'done')) {
      throw new Error(
        `The chat has your words, but the request was already ${decided === 'done' ? 'approved' : 'rejected'}.`
      )
    }
    return result
  }

  const start = (asked: Sending, tries: number): Promise<HqOwnerWordsResult> => {
    const { entry, words } = asked
    const line = entry.address ?? entry.id
    let inQueue = (): void => undefined
    const waits = new Promise<void>((resolve) => {
      inQueue = resolve
    })
    const queued = (sessionId: string): void => {
      // Why on the card now: the phone clears its reply, and the chat may take the words an hour later.
      pulse.record([...failuresClosed(entry.id), failureRow(asked, IN_QUEUE, false)])
      run.chat = sessionId
      inQueue()
    }
    const sending = { ...asked, queued }
    const done = (lines.get(line) ?? Promise.resolve())
      .catch(() => null)
      .then(() => carry(sending, tries))
      .finally(() => {
        underWay.delete(entry.id)
        if (lines.get(line) === ahead) {
          lines.delete(line)
        }
      })
    // Why not to the end: words in a chat's queue keep their place there, and that chat is known.
    const ahead = Promise.race([done, waits]).catch(() => null)
    lines.set(line, ahead)
    const run = {
      words,
      outcome: asked.attempt.outcome,
      done,
      waits,
      line,
      chat: null as string | null
    }
    underWay.set(entry.id, run)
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
    async answer({ entryId, text, outcome, chat, phone, queued }) {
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
          void running.waits.then(queued)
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
      const given = attemptsOf(entry.id)
        .filter((row) => row.status === 'done' && row.body === words)
        .map(readAttempt)
        .find((attempt) => attempt?.outcome === decision)
      if (given?.sessionId) {
        return {
          address: entry.address,
          recorded: { added: 0, settled: 0, moved: 0 },
          chat: { sessionId: given.sessionId, name: deps.name(given.sessionId), started: false }
        }
      }
      if (entry.status !== 'open') {
        throw new Error('This card is already answered.')
      }
      if (decision && entry.refId && !deps.undecided(entry.refId)) {
        throw new Error('This request was already decided; nothing was sent.')
      }
      const attempt = { ...plan(entry, words, decision, chat), phone }
      const doubtful = attemptsOf(entry.id).some(
        (row) => readAttempt(row)?.operationId === attempt.operationId
      )
      const sending = { entry, words, attempt, doubtful }
      // Why before the launch: a quit while the chat starts must not lose his words.
      pulse.record([attemptRow(sending, 'open'), ...failuresClosed(entry.id)])
      const done = start(sending, TRIES)
      void underWay.get(entry.id)?.waits.then(queued)
      return done
    },
    deciding(draftId) {
      // Why the saved rows: words the last run left are his decision too, before the start takes them up.
      return pulse.list({ source: HQ_OWNER_WORDS_SOURCE, status: 'open' }).some((row) => {
        const attempt = readAttempt(row)
        return !!attempt?.outcome && pulse.getEntry(attempt.card)?.refId === draftId
      })
    },
    resume() {
      pulse.list({ source: HQ_OWNER_WORDS_SOURCE, status: 'open' }).forEach(takeUp)
    }
  }
}
