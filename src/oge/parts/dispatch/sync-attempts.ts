import type { WindowChat } from '../../host/window'
import type { DispatchAttempt, DispatchBook } from './dispatch-book'
import { SILENT_AFTER_MS } from './dispatch-limits'

const CHECK_EVERY_MS = 10 * 60_000
const START_TIMEOUT_MS = 60_000
const MAX_FAILED_STARTS = 3
const MAX_SILENT_CHECKS = 3

/** A chat that did not start, or died in the middle of a turn. The third in a row stops the row. */
function lost(
  book: DispatchBook,
  attempt: DispatchAttempt,
  reason: string,
  wasRunning: boolean
): void {
  const failed = book.task(attempt.task)!.failed_starts + 1
  const asleep = attempt.session_id !== null
  book.setAttempt(attempt.id, { state: asleep ? 'asleep' : 'ended', silent_checks: 0 })
  book.setTask(attempt.task, { failed_starts: failed })
  if (failed >= MAX_FAILED_STARTS) {
    book.setTask(attempt.task, { state: 'stopped' })
    book.ask(
      `start:${attempt.id}:${book.tx.now()}`,
      attempt.task,
      `${failed} starts failed in a row. Last: ${reason}`
    )
  } else if (!asleep) {
    book.setTask(attempt.task, { state: 'queued' })
  } else if (wasRunning) {
    // The same chat goes on: it knows more than any new one.
    book.write(
      `lost:${attempt.id}:${book.tx.now()}`,
      attempt.task,
      book.task(attempt.task)!.step ? 'step' : 'nudge',
      'Your process stopped in the middle of a turn. See what is done, then go on.'
    )
  }
}

function syncStarting(
  book: DispatchBook,
  attempt: DispatchAttempt,
  chat: WindowChat | undefined
): void {
  if (chat && chat.status !== 'exited') {
    book.setAttempt(attempt.id, {
      state: 'live',
      host_id: chat.hostId,
      session_id: chat.sessionId ?? attempt.session_id
    })
    return
  }
  const late = book.tx.now() - attempt.started_at >= START_TIMEOUT_MS
  if (attempt.start_error || late) {
    lost(book, attempt, attempt.start_error ?? 'the window shows no such chat', false)
  }
}

/** Silence proves nothing: a check is due, then the next, and the third with no sign of life is a question. */
function silent(book: DispatchBook, attempt: DispatchAttempt, about: string): void {
  if (book.tx.now() - attempt.checked_at < CHECK_EVERY_MS) {
    return
  }
  const checks = attempt.silent_checks + 1
  book.setAttempt(attempt.id, { silent_checks: checks, checked_at: 0 })
  if (checks > MAX_SILENT_CHECKS) {
    book.ask(`silent:${attempt.id}`, attempt.task, `${about}. Nothing was restarted.`)
  }
}

function syncLive(
  book: DispatchBook,
  attempt: DispatchAttempt,
  chat: WindowChat | undefined
): void {
  const reported = attempt.report !== null
  if (!chat) {
    if (!reported) {
      silent(book, attempt, 'The window no longer lists the chat')
    }
    return
  }
  const session = chat.sessionId ?? attempt.session_id
  if (chat.status === 'exited') {
    book.setAttempt(attempt.id, { session_id: session })
    if (reported || (attempt.status === 'idle' && session)) {
      book.setAttempt(attempt.id, { state: 'asleep' })
    } else {
      lost(book, { ...attempt, session_id: session }, 'the chat died in the middle of a turn', true)
    }
    return
  }
  if (attempt.status === 'working' && chat.status === 'idle') {
    book.setTask(attempt.task, { failed_starts: 0 })
  }
  book.setAttempt(attempt.id, { session_id: session, status: chat.status })
  const quiet = book.tx.now() - chat.lastActivityAt >= SILENT_AFTER_MS
  if (chat.status === 'working' && quiet && !reported) {
    silent(book, attempt, 'The chat works but has shown nothing new for long')
  } else if (attempt.silent_checks > 0) {
    book.setAttempt(attempt.id, { silent_checks: 0, checked_at: 0 })
    book.closeQuestion(`silent:${attempt.id}`)
  }
  if (chat.status === 'blocked' && !reported) {
    book.ask(`blocked:${attempt.id}`, attempt.task, 'The chat stands at a question of its own.')
  } else {
    book.closeQuestion(`blocked:${attempt.id}`)
  }
}

/** Another app took over: what ran in the old one goes on here, in the same conversation. */
function moveWindow(book: DispatchBook, attempt: DispatchAttempt): void {
  if (attempt.report) {
    book.setAttempt(attempt.id, { state: 'asleep' })
    return
  }
  const { failed_starts } = book.task(attempt.task)!
  book.setTask(attempt.task, { failed_starts: 0 })
  lost(book, attempt, 'the window changed', attempt.status !== 'idle')
  book.setTask(attempt.task, { failed_starts })
}

/** Brings the book in line with what the window shows. */
export function syncAttempts(
  book: DispatchBook,
  window: string,
  seen: readonly WindowChat[]
): void {
  for (const attempt of book.attempts('starting', 'live')) {
    if (attempt.window !== window) {
      moveWindow(book, attempt)
      continue
    }
    const named = seen.filter((chat) => chat.name === attempt.id)
    if (attempt.state === 'starting') {
      syncStarting(book, attempt, named.find((chat) => chat.status !== 'exited') ?? named[0])
    } else {
      syncLive(
        book,
        attempt,
        named.find((chat) => chat.hostId === attempt.host_id)
      )
    }
  }
}
