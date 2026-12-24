import type { WindowChat } from '../../host/window'
import type { DispatchAttempt, DispatchBook, DispatchTask } from './dispatch-book'

/** Claude's own compaction, set for this one chat; only `--settings` wins over the owner's setting. */
export const leadArgs = (windowTokens: number): string[] => [
  '--settings',
  JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(windowTokens) } })
]

/** A lead goes on in one chat: the plan is written down, the chat is compacted, the plan is read again.
 *  Until then only the letters of these steps reach it. */
export function stepLead(
  book: DispatchBook,
  task: DispatchTask,
  attempt: DispatchAttempt,
  /** Null = its process is not running. */
  chat: WindowChat | null,
  options: { compactAt: number; planMark: (path: string) => string | null }
): void {
  if (task.parent !== null || !task.plan_path) {
    return
  }
  const go = (step: 'plan' | 'compact' | 'reread', body: string): void => {
    const mark = step === 'plan' ? options.planMark(task.plan_path!) : task.step_mark
    book.setTask(task.id, { step, step_mark: mark })
    book.write(`${step}:${attempt.id}:${book.tx.now()}`, task.id, 'step', body)
  }
  if (!chat) {
    if (task.step && book.unsent(task.id, ['step']).length === 0) {
      go('reread', `Read the plan ${task.plan_path} again, then go on from it.`)
    }
    return
  }
  if (chat.contextTokens === null) {
    return
  }
  const big = chat.contextTokens >= options.compactAt
  if (task.step === null) {
    if (big) {
      go(
        'plan',
        `The context is almost full. Bring the plan ${task.plan_path} up to date now: what is done, what is next, what you wait for. Then end the turn.`
      )
    }
    return
  }
  if (chat.status !== 'idle' || book.unsent(task.id, ['step']).length > 0) {
    return
  }
  const question = `step:${attempt.id}`
  if (task.step === 'reread') {
    book.setTask(task.id, { step: null, step_mark: null })
  } else if (!big) {
    // Compacted, by this or by itself: either way the plan is what it remembers by.
    go('reread', `Read the plan ${task.plan_path} again, then go on from it.`)
  } else if (task.step === 'plan') {
    const mark = options.planMark(task.plan_path)
    if (mark === null || mark === task.step_mark) {
      book.ask(question, task.id, 'The lead did not update its plan, so its chat is not compacted.')
      return
    }
    go('compact', '/compact')
  } else {
    book.ask(question, task.id, 'The lead’s chat is still too long after it was compacted.')
    return
  }
  book.closeQuestion(question)
}
