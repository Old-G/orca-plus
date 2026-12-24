import type { OgeTx } from '../../store/oge-tx'
import { TRACE } from './work-sources'

export type ThreadTrace = { chat: string; via: string; at: number; work: string | null }

const SLACK_URL =
  /slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?(?:.*&)?thread_ts=(\d+\.\d+))?/
const CLICKUP_TASK = /clickup\.com\/t\/(?:\d+\/)?([A-Z]+-\d+)/

/** The conversation key a link or a source reference points at; null when it names none. */
export function threadKeyOf(ref: string | null): string | null {
  if (!ref) {
    return null
  }
  const url = SLACK_URL.exec(ref)
  if (url) {
    return `slack:${url[1]}:${url[4] ?? `${url[2]}.${url[3]}`}`
  }
  const task = CLICKUP_TASK.exec(ref)
  if (task) {
    return `clickup:${task[1]}`
  }
  return /^(?:slack:[A-Z0-9]+:\d+\.\d+|clickup:[A-Z]+-\d+|gitlab:\S+)$/.test(ref) ? ref : null
}

export function addTrace(
  tx: OgeTx,
  record: string,
  via: 'sent' | 'wait',
  trace: { thread: string; chat: string; at: number }
): void {
  tx.all(TRACE, record, via, trace.thread, trace.chat, trace.at)
}

/** Which chats were in this thread and what work each did there, newest first. */
export function tracesOf(tx: OgeTx, thread: string): ThreadTrace[] {
  return tx
    .all('SELECT * FROM works_trace WHERE thread = ? ORDER BY at DESC, record, via', thread)
    .map((row) => ({
      chat: String(row.chat),
      via: String(row.via),
      at: Number(row.at),
      work: row.work_id === null ? null : String(row.work_id)
    }))
}

/** The thread's work, by its newest trace (up to `at`); `thread:<key>` when no chat of ours was there. */
export function workOfThread(tx: OgeTx, thread: string, at = Number.MAX_SAFE_INTEGER): string {
  const traces = tracesOf(tx, thread).filter((trace) => trace.work)
  const trace = traces.find((known) => known.at <= at) ?? traces.at(-1)
  return trace?.work ?? `thread:${thread}`
}
