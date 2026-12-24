import { FakeWindow } from '../../host/fake-window'
import type { ChatWindow, WindowChat } from '../../host/window'
import type { OgeStore } from '../../store/oge-store'
import type { DispatchAttempt, DispatchTask } from './dispatch-book'
import { DISPATCH_ACTOR, DispatchDesk } from './dispatch-desk'
import { MAX_WORKING, SLEEP_AFTER_MS } from './dispatch-limits'
import { leadArgs, stepLead } from './lead-plan'
import { syncAttempts } from './sync-attempts'

const LETTER_TRIES = 3
const STOP_TRIES = 3
const COMPACT_AT_TOKENS = 230_000
const COMPACT_WINDOW_TOKENS = 300_000
const MAX_DIFF_CHARS = 20_000

export type DispatcherOptions = {
  /** The unfinished change in a folder, for the chat that takes the task over. */
  diffOf: (cwd: string) => Promise<string>
  /** Changes when the plan file does; null = no such file. */
  planMark: (path: string) => string | null
  compactAt?: number
}
const why = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Runs chats through the window contract and nothing else. `tick` does the acting, one at a time. */
export class Dispatcher extends DispatchDesk {
  private ticking: Promise<void> | null = null

  constructor(
    store: OgeStore,
    private readonly window: ChatWindow,
    private readonly options: DispatcherOptions
  ) {
    super(store)
    if (!FakeWindow.is(window)) {
      throw new Error('oge: this build runs chats only in a fake window')
    }
  }

  tick(): Promise<void> {
    this.ticking ??= this.run().finally(() => {
      this.ticking = null
    })
    return this.ticking
  }

  private async run(): Promise<void> {
    let seen: readonly WindowChat[]
    try {
      seen = await this.window.list()
    } catch {
      return // a window that does not answer says nothing about its chats
    }
    this.write((book) => {
      syncAttempts(book, this.window.name, seen)
      for (const attempt of book.attempts('live', 'asleep')) {
        const chat = attempt.state === 'live' && seen.find((one) => one.hostId === attempt.host_id)
        const task = book.task(attempt.task)!
        if (chat !== undefined && task.state === 'running') {
          stepLead(book, task, attempt, chat || null, {
            compactAt: this.options.compactAt ?? COMPACT_AT_TOKENS,
            planMark: this.options.planMark
          })
        }
      }
    })
    await this.checkSilent()
    const running = await this.stopReplaced(seen)
    const starting = this.book.attempts('starting').length
    // Why every chat of the window: the Mac is one, whoever started them.
    const slots = {
      free: MAX_WORKING - starting - running.filter((chat) => chat.status === 'working').length
    }
    await this.deliver(slots)
    await this.launch(slots, running)
    await this.sleepIdle(seen)
  }

  /** Looks at the screen of a chat that went silent: a new line is a sign of life. */
  private async checkSilent(): Promise<void> {
    for (const attempt of this.book.attempts('live')) {
      if (attempt.silent_checks === 0 || attempt.checked_at !== 0) {
        continue
      }
      const screen = await this.window.read(attempt.host_id!, 20).catch(() => null)
      this.write((book) => {
        book.setAttempt(attempt.id, { checked_at: book.tx.now() })
        if (screen !== null && screen !== attempt.screen) {
          book.setAttempt(attempt.id, { screen, silent_checks: 0 })
          book.closeQuestion(`silent:${attempt.id}`)
        }
      })
    }
  }

  /** No two chats at one task: the earlier one is stopped before the next may start. */
  private async stopReplaced(seen: readonly WindowChat[]): Promise<WindowChat[]> {
    const running: WindowChat[] = []
    for (const chat of seen.filter(({ status }) => status !== 'exited')) {
      const attempt = this.book.attempt(chat.name)
      if (attempt?.state !== 'ended') {
        running.push(chat)
        continue
      }
      try {
        await this.window.stop(chat.hostId)
      } catch (error) {
        running.push(chat)
        this.write((book) => {
          book.setAttempt(attempt.id, { silent_checks: attempt.silent_checks + 1 })
          if (attempt.silent_checks + 1 === STOP_TRIES) {
            book.ask(
              `stop:${attempt.id}`,
              attempt.task,
              `The replaced chat does not stop: ${why(error)}`
            )
          }
        })
      }
    }
    return running
  }

  private async deliver(slots: { free: number }): Promise<void> {
    for (const { id, task: taskId } of this.book.attempts('live', 'asleep')) {
      const task = this.book.task(taskId)!
      if (task.state !== 'running') {
        continue
      }
      for (const letter of this.book.unsent(taskId, task.step ? ['step', 'answer'] : undefined)) {
        const before = this.book.attempt(id)!
        const blocked = before.status === 'blocked'
        if (blocked && letter.kind !== 'answer') {
          continue
        }
        const idle = before.state === 'asleep' || before.status !== 'working'
        if (idle && slots.free <= 0) {
          break
        }
        const attempt = before.state === 'asleep' ? await this.wake(task, before, slots) : before
        if (attempt?.state !== 'live') {
          break
        }
        // Why before the call: one that fails may have reached the chat. A woken chat already took its slot.
        if (idle && before.state !== 'asleep') {
          slots.free--
        }
        this.write((book) => book.setLetter(letter.id, 'sending'))
        try {
          const text =
            letter.tries > 0 ? `(You may have this already.) ${letter.body}` : letter.body
          await (blocked
            ? this.window.answer(attempt.host_id!, letter.body)
            : this.window.send(attempt.host_id!, text))
        } catch (error) {
          if (letter.tries + 1 >= LETTER_TRIES) {
            this.write((book) => {
              book.setTask(taskId, { state: 'stopped' })
              book.ask(
                `letter:${letter.id}`,
                taskId,
                `A letter does not reach the chat: ${why(error)}`
              )
            })
          }
          break
        }
        this.write((book) => {
          book.setLetter(letter.id, 'sent')
          book.setAttempt(id, { status: 'working' })
          if (blocked) {
            book.closeQuestion(`blocked:${id}`)
          }
        })
      }
    }
  }

  private startOf(task: DispatchTask, attempt: DispatchAttempt) {
    const args = task.parent === null ? leadArgs(COMPACT_WINDOW_TOKENS) : []
    return { name: attempt.id, cwd: task.cwd, args, env: {} }
  }

  /** Written down before the call; after a crash or an error the window's list tells what came of it. */
  private async start(
    attempt: DispatchAttempt,
    slots: { free: number },
    call: () => Promise<{ hostId: string }>
  ): Promise<boolean> {
    slots.free--
    try {
      const { hostId } = await call()
      this.write((book) => book.setAttempt(attempt.id, { state: 'live', host_id: hostId }))
      return true
    } catch (error) {
      this.write((book) => book.setAttempt(attempt.id, { start_error: why(error) }))
      return false
    }
  }

  private async wake(
    task: DispatchTask,
    attempt: DispatchAttempt,
    slots: { free: number }
  ): Promise<DispatchAttempt | undefined> {
    this.write((book) =>
      book.setAttempt(attempt.id, {
        state: 'starting',
        window: this.window.name,
        status: 'idle',
        start_error: null,
        started_at: book.tx.now()
      })
    )
    await this.start(attempt, slots, () =>
      this.window.resume(attempt.session_id!, this.startOf(task, attempt))
    )
    return this.book.attempt(attempt.id)
  }

  private async launch(slots: { free: number }, running: readonly WindowChat[]): Promise<void> {
    const tasks = this.book.queued()
    const occupied = new Set(running.map((chat) => this.book.attempt(chat.name)?.task))
    for (const task of tasks) {
      if (slots.free <= 0) {
        return
      }
      if (occupied.has(task.id)) {
        continue
      }
      const diff = task.fresh ? await this.diff(task.cwd) : ''
      const attempt = this.write((book) => {
        book.setTask(task.id, { state: 'running' })
        const next = book.addAttempt(task.id, this.window.name)
        book.setAttempt(next.id, { status: 'working' })
        return next
      })
      const prompt = [
        task.brief,
        `This is attempt ${attempt.n} of ${task.id}. End with one final report under this number.`,
        task.note && `What is known from the attempts before:\n${task.note}`,
        diff && `The change so far:\n${diff}`
      ]
      await this.start(attempt, slots, () =>
        this.window.launch({
          ...this.startOf(task, attempt),
          prompt: prompt.filter(Boolean).join('\n\n')
        })
      )
    }
  }

  private async diff(cwd: string): Promise<string> {
    try {
      const diff = await this.options.diffOf(cwd)
      return diff.length > MAX_DIFF_CHARS
        ? `${diff.slice(0, MAX_DIFF_CHARS)}\n… cut here, the rest is in ${cwd}`
        : diff
    } catch (error) {
      return `It could not be read (${why(error)}); look in ${cwd}.`
    }
  }

  /** An idle chat's process goes, its conversation stays; the next letter brings it back. */
  private async sleepIdle(seen: readonly WindowChat[]): Promise<void> {
    for (const attempt of this.book.attempts('live')) {
      const chat = seen.find((one) => one.hostId === attempt.host_id)
      const task = this.book.task(attempt.task)!
      const now = this.store.as(DISPATCH_ACTOR).now()
      if (
        attempt.status !== 'idle' ||
        chat?.status !== 'idle' ||
        chat.background !== false ||
        now - chat.lastActivityAt < SLEEP_AFTER_MS ||
        task.step ||
        (task.state === 'running' && this.book.unsent(task.id).length > 0)
      ) {
        continue
      }
      if (this.askForReport(task, attempt) || !(attempt.session_id || attempt.report)) {
        continue
      }
      try {
        if ((await this.window.stop(attempt.host_id!, { onlyIdle: true })) === 'stopped') {
          this.write((book) => book.setAttempt(attempt.id, { state: 'asleep' }))
        }
      } catch {
        // The next list tells whether it stopped.
      }
    }
  }

  /** A worker that ended its turn and said nothing: one reminder, then a question. True = reminded now. */
  private askForReport(task: DispatchTask, attempt: DispatchAttempt): boolean {
    if (task.parent === null || task.state !== 'running' || attempt.report) {
      return false
    }
    return this.write((book) => {
      if (book.questions(task.id).length > 0) {
        return false
      }
      const text = 'You ended the turn without a final report. Go on, ask a question or report.'
      if (book.write(`finish:${attempt.id}`, task.id, 'nudge', text)) {
        return true
      }
      book.ask(`quiet:${attempt.id}`, task.id, 'The chat is idle and gives no final report.')
      return false
    })
  }
}
