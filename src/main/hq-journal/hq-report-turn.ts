import { randomUUID } from 'node:crypto'
import { HQ_JOURNAL_REPORT_SOURCE, type HqJournalEntry } from '../../shared/hq-journal'
import { reportUrgency } from '../../shared/hq-report-urgency'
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

function sentStatus(row: HqJournalEntry) {
  const text = row.replyTo ? (row.body ?? '').replace(/^> [^\n]*\n\n/, '') : (row.body ?? '')
  return hqReportStatus(text) === 'done' ? 'DONE' : reportUrgency(text.replace(/[`*_#>~]/g, ''))
}

/** `sent`: what one chat was sent, newest first. True when the report's own turn already told it this outcome. */
export function toldInTurn(sent: readonly HqJournalEntry[], report: HqJournalEntry): boolean {
  const turn = turnEndOf(report)
  if (!turn || report.needs.startsWith('owner:')) {
    return false
  }
  const own = sent
    .filter(
      (row) =>
        row.dedupeKey?.startsWith(`chat-send:${report.sessionId}:`) && turnEndOf(row) === turn
    )
    .map(sentStatus)
    .find((status) => status !== null)
  if (!own) {
    return false
  }
  const status = statusOf(report)
  if (status !== 'TURN REPORT') {
    return own === status
  }
  return own === 'DONE' || hqReportStatus(report.body ?? report.title) !== 'done'
}
