import { parseArgs } from 'node:util'
import type { OgeHostContext } from '../../kernel/part'
import { answerWork, openToRead } from './work-answer'

const WORK_USAGE = 'oge work [<plan | work id | chat>] --chat <id of the asking chat> [--note]'

/** The answer is for `--chat`: its room is the one on record, and without a name it is that chat's own work. */
export function workCommand({ home }: OgeHostContext, args: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: { chat: { type: 'string' }, note: { type: 'boolean' } }
  })
  if (!values.chat || positionals.length > 1) {
    console.error(WORK_USAGE)
    return 2
  }
  const db = openToRead(home)
  try {
    const { found, text } = answerWork(
      db,
      values.chat,
      positionals[0],
      values.note ? 'note' : 'context'
    )
    ;(found ? console.log : console.error)(text)
    return found ? 0 : 1
  } finally {
    db.close()
  }
}
