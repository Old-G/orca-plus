import type { DispatchAttempt, DispatchTask } from './dispatch-book'

const MAX_DIFF_CHARS = 20_000

export const why = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** All that a new chat knows about its task. */
export const taskPrompt = (task: DispatchTask, attempt: DispatchAttempt, diff: string): string =>
  [
    task.brief,
    `This is attempt ${attempt.n} of ${task.id}. End with one final report under this number.`,
    task.note && `What is known from the attempts before:\n${task.note}`,
    diff && `The change so far:\n${diff}`
  ]
    .filter(Boolean)
    .join('\n\n')

export async function readDiff(
  diffOf: (cwd: string) => Promise<string>,
  cwd: string
): Promise<string> {
  try {
    const diff = await diffOf(cwd)
    return diff.length > MAX_DIFF_CHARS
      ? `${diff.slice(0, MAX_DIFF_CHARS)}\n… cut here, the rest is in ${cwd}`
      : diff
  } catch (error) {
    return `It could not be read (${why(error)}); look in ${cwd}.`
  }
}
