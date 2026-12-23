import { randomUUID } from 'node:crypto'
import { HQ_JOURNAL_REPORT_SOURCE, type HqJournalEntry } from '../../shared/hq-journal'
import { reportUrgency } from '../../shared/hq-report-urgency'
import { hqKeepsOpen } from '../hq-sessions/hq-cleanup-reply'
import { hqReportStatus } from '../hq-sessions/hq-report-status'
import { statusOf } from './hq-report-notice'

/** The chat turn a journal row was written in: the end of its dedupe key, so the table needs no column. */
export const turnKeyEnd = (turnId: string | null | undefined) =>
  turnId ? `:turn:${encodeURIComponent(turnId)}` : ''

const turnEndOf = (row: HqJournalEntry) => /:turn:[^:]+$/.exec(row.dedupeKey ?? '')?.[0] ?? null

/** An `operationId` stays the whole key: its retry, in whatever turn, is the same row. */
export function chatSendKey(
  sender: string | null,
  stamp: string,
  operationId: string | undefined,
  turnId: string | null | undefined
): string {
  return sender
    ? `chat-send:${sender}:${stamp}${operationId ?? `${randomUUID()}${turnKeyEnd(turnId)}`}`
    : `owner-send:${operationId ?? randomUUID()}`
}

export type HqChatTurns = { active: string | null; latest: string | null }

/** Why checked: a hook reads the turn from the transcript, where a turn no message opened is not seen. */
export function chatReportKey(
  sessionId: string,
  at: number,
  named: string | undefined,
  turns: HqChatTurns | null | undefined
): string {
  const known = named === turns?.active || named === turns?.latest
  return `${HQ_JOURNAL_REPORT_SOURCE}:${sessionId}:${at}:${randomUUID()}${turnKeyEnd(known ? named : null)}`
}

/** The turn a report names; null when it names none. */
export function reportTurn(report: HqJournalEntry): string | null {
  const end = turnEndOf(report)
  return end ? decodeURIComponent(end.slice(':turn:'.length)) : null
}

const sentText = (row: HqJournalEntry) =>
  row.replyTo ? (row.body ?? '').replace(/^> [^\n]*\n\n/, '') : (row.body ?? '')

function sentStatus(text: string) {
  return hqReportStatus(text) === 'done' ? 'DONE' : reportUrgency(text.replace(/[`*_#>~]/g, ''))
}

// Why this wide: a word too many costs the Lead a repeat, a word too few costs it a question.
const ASKS_OR_WAITS =
  /\?(?![\w=&%])|(?<![\p{L}\p{N}_])(?:needs? decision|blocked|waiting (?:for|on)|(?<!not )needs?|(?<!не )жд(?:у|[её]т|[её]м|ут|ать)|заблокир\p{L}*|подтверди(?:те)?|подтвержден\p{L}*|(?<!не )нуж(?:ен|на|но|ны)|реши(?:те)?|решать)(?![\p{L}\p{N}_])/iu

function asksOrWaits(report: HqJournalEntry, text: string): boolean {
  return (
    ASKS_OR_WAITS.test(text) ||
    hqKeepsOpen(text) ||
    statusOf({ ...report, body: text }) !== 'TURN REPORT'
  )
}

// A severity (P1) is no task.
const TASK = /(?<![\p{L}\p{N}_-])(?!P[0-3]s?(?![\p{L}\p{N}_]))\p{Lu}{1,5}-?\d+[\p{L}\p{N}_]*/gu
const tasksIn = (text: string) => text.match(TASK) ?? []

const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()

/** The row keeps one cut line, so its turn's whole answer is read elsewhere; this says it is that answer. */
function opensAnswer(report: HqJournalEntry, answer: string): boolean {
  const said = letters((report.body ?? '').replace(/^Done: /, '')).slice(0, 40)
  return said !== '' && letters(answer).includes(said)
}

/**
 * True when the report brings its Lead nothing new: the chat sent it a DONE in the report's own turn, and the
 * turn's whole answer neither asks, nor waits, nor names a task the DONE did not. `sent`: what the Lead was
 * sent, newest first. `answer`: null when it could not be read, and then the report goes.
 */
export function toldInTurn(
  sent: readonly HqJournalEntry[],
  report: HqJournalEntry,
  answer: string | null
): boolean {
  const turn = turnEndOf(report)
  if (!turn || !answer || report.needs !== 'nobody' || !opensAnswer(report, answer)) {
    return false
  }
  const own = sent
    .filter(
      (row) =>
        row.dedupeKey?.startsWith(`chat-send:${report.sessionId}:`) && turnEndOf(row) === turn
    )
    .map(sentText)
  if (own.map(sentStatus).find((status) => status !== null) !== 'DONE') {
    return false
  }
  const said = `${report.body}\n${answer}`
  const told = new Set(own.flatMap(tasksIn))
  return !asksOrWaits(report, said) && tasksIn(said).every((task) => told.has(task))
}
