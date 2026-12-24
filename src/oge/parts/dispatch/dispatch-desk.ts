import type { OgeStore } from '../../store/oge-store'
import {
  DispatchBook,
  type DispatchAttempt,
  type DispatchQuestion,
  type DispatchTask
} from './dispatch-book'

const NOTE_AT = 3
const FRESH_CHAT_AT = 5
export const DISPATCH_ACTOR = 'dispatch'

export type NewTask = {
  id: string
  /** The lead's task; without it this chat leads. */
  parent?: string
  work?: string
  cwd: string
  brief: string
  planPath?: string
}
type FromChat = { task: string; attempt: number }
/** `repeat`: told already, or the final report is in and nothing after it counts. Not done yet: `unread` = letters
 *  came that the chat has not seen, `open-workers` = its workers would report to nobody. */
export type Heard = 'accepted' | 'repeat' | 'late' | 'unread' | 'open-workers'

/** Where tasks, letters and reports are written down. It starts and sends nothing: that is the dispatcher's. */
export class DispatchDesk {
  constructor(protected readonly store: OgeStore) {}

  protected write<T>(work: (book: DispatchBook) => T): T {
    return this.store.transaction(DISPATCH_ACTOR, (tx) => work(new DispatchBook(tx)))
  }

  protected get book(): DispatchBook {
    return new DispatchBook(this.store.as(DISPATCH_ACTOR))
  }

  add(task: NewTask): void {
    this.write((book) => {
      if (task.parent !== undefined) {
        const lead = book.task(task.parent)
        if (!lead) {
          throw new Error(`oge: no lead ${task.parent}`)
        }
        if (lead.state === 'done') {
          throw new Error(`oge: lead ${lead.id} is done and takes no workers`)
        }
        if (lead.parent !== null) {
          throw new Error(
            `oge: ${lead.id} is a worker and starts no chats; ask its lead ${lead.parent}`
          )
        }
      }
      book.addTask(
        {
          id: task.id,
          parent: task.parent ?? null,
          cwd: task.cwd,
          brief: task.brief,
          plan_path: task.planPath ?? null
        },
        task.work ?? null
      )
    })
  }

  /** False: the task is closed or unknown, so nobody would read it. */
  tell(task: string, id: string, text: string): boolean {
    return this.write((book) => {
      const state = book.task(task)?.state
      if (!state || state === 'done') {
        return false
      }
      book.write(id, task, 'text', text)
      return true
    })
  }

  questions(): DispatchQuestion[] {
    return this.book.questions()
  }

  /** A stopped worker gets a new chat with the answer; anyone else goes on in the same one. */
  reply(question: string, text: string): boolean {
    return this.write((book) => {
      const asked = book.questions().find(({ id }) => id === question)
      const task = asked && book.task(asked.task)
      if (!asked || !task) {
        return false
      }
      book.closeQuestion(question)
      if (task.state === 'done') {
        return true
      }
      const attempt = book.latest(task.id)
      const answer = `Answer to «${asked.body}»: ${text}`
      if (task.state === 'stopped') {
        book.countAnew(task.id)
        if (task.parent !== null || !attempt || attempt.state === 'ended') {
          book.addNote(task.id, answer)
          this.replace(book, task.id, attempt)
          return true
        }
        book.setAttempt(attempt.id, { report: null })
        book.setTask(task.id, { state: 'running' })
      }
      const id = `reply:${question}:${book.tx.now()}`
      if (question.startsWith('blocked:')) {
        book.write(id, task.id, 'answer', text, question)
      } else {
        book.write(id, task.id, task.step ? 'step' : 'text', answer)
      }
      return true
    })
  }

  /** Gives a task up: its chat is stopped and its lead may finish without it. False = nothing to close. */
  cancel(id: string): boolean {
    return this.write((book) => {
      const task = book.task(id)
      if (!task || task.state === 'done' || book.openWorkers(id)) {
        return false
      }
      this.replace(book, id, book.latest(id))
      book.setTask(id, { state: 'done' })
      book.tx.event('dispatch.cancelled', 'dispatch_task', id, {})
      if (task.parent) {
        book.write(
          `cancelled:${id}`,
          task.parent,
          'text',
          `${id} is given up: no report will come.`
        )
      }
      return true
    })
  }

  private replace(book: DispatchBook, task: string, attempt: DispatchAttempt | undefined): void {
    if (attempt) {
      book.setAttempt(attempt.id, { state: 'ended', silent_checks: 0 })
    }
    book.dropPersonal(task)
    book.closeQuestions(task)
    book.setTask(task, { state: 'queued' })
  }

  /** Only the chat that carries the task now is heard. */
  private hear(
    from: FromChat,
    work: (book: DispatchBook, task: DispatchTask, attempt: DispatchAttempt) => Heard
  ): Heard {
    return this.write((book) => {
      const task = book.task(from.task)
      const attempt = book.latest(from.task)
      if (!task || !attempt || attempt.n !== from.attempt) {
        return 'late'
      }
      if (attempt.report) {
        return 'repeat'
      }
      if (attempt.state === 'ended') {
        return 'late'
      }
      return work(book, task, attempt)
    })
  }

  /** The one final report. `failed` = could not finish; a finished check with bad news is `done`. */
  report(from: FromChat, outcome: 'done' | 'failed', text: string): Heard {
    return this.hear(from, (book, task, attempt) => {
      if (outcome === 'done' && book.openWorkers(task.id)) {
        return 'open-workers'
      }
      if (outcome === 'done' && book.unsent(task.id, ['text']).length > 0) {
        return 'unread'
      }
      book.setAttempt(attempt.id, { report: outcome, report_text: text })
      book.tx.event('dispatch.report', 'dispatch_task', task.id, { attempt: attempt.n, outcome })
      book.closeQuestions(task.id)
      if (outcome === 'failed') {
        book.addNote(task.id, `Attempt ${attempt.n} could not finish: ${text}`)
        book.setTask(task.id, { state: 'stopped' })
        book.ask(`failed:${attempt.id}`, task.id, `Attempt ${attempt.n} could not finish: ${text}`)
        return 'accepted'
      }
      book.setTask(task.id, { state: 'done' })
      if (task.parent) {
        book.write(`report:${attempt.id}`, task.parent, 'text', `${task.id} is done: ${text}`)
      }
      return 'accepted'
    })
  }

  ask(from: FromChat, id: string, text: string): Heard {
    return this.hear(from, (book, task) => {
      book.ask(`asked:${task.id}:${id}`, task.id, text)
      return 'accepted'
    })
  }

  note(from: FromChat, text: string): Heard {
    return this.hear(from, (book, task) => {
      book.addNote(task.id, `Attempt ${from.attempt}: ${text}`)
      return 'accepted'
    })
  }

  /** `run` names one run of the check: told twice, it counts once. */
  check(from: FromChat, check: { run: string; name: string; green: boolean; why: string }): Heard {
    return this.hear(from, (book, task, attempt) => {
      if (!book.addCheck(check.run, task.id, check.name, check.green, check.why)) {
        return 'repeat'
      }
      const failures = book.failures(task.id, check.name)
      if (check.green || (failures.length !== NOTE_AT && failures.length !== FRESH_CHAT_AT)) {
        return 'accepted'
      }
      if (failures.length === NOTE_AT) {
        const tried = failures.map((reason, i) => `${i + 1}. ${reason}`).join('\n')
        book.addNote(task.id, `«${check.name}» failed ${NOTE_AT} times:\n${tried}`)
        book.write(
          `note:${check.run}`,
          task.id,
          'nudge',
          `«${check.name}» failed ${NOTE_AT} times in a row. Before the next try, leave a note: what you tried, why it did not work, what you will do differently.`
        )
        return 'accepted'
      }
      book.addNote(task.id, `Then it failed twice more: ${failures.slice(NOTE_AT).join('; ')}`)
      if (task.parent === null || task.fresh) {
        book.setTask(task.id, { state: 'stopped' })
        const who = task.fresh ? 'A fresh chat' : 'The lead'
        book.ask(
          `check:${check.run}`,
          task.id,
          `${who} failed «${check.name}» ${FRESH_CHAT_AT} times in a row. Last: ${check.why}`
        )
        return 'accepted'
      }
      book.countAnew(task.id)
      book.setTask(task.id, { fresh: 1 })
      this.replace(book, task.id, attempt)
      return 'accepted'
    })
  }
}
