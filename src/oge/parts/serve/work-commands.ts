import { parseArgs } from 'node:util'
import type { OgeHostContext } from '../../kernel/part'
import { answerWork, openToRead } from './work-answer'

const WORK_USAGE = 'oge work [<plan | work id | chat>] (--room <room> | --chat <chat id>) [--note]'

function options(args: readonly string[]) {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      room: { type: 'string' },
      chat: { type: 'string' },
      note: { type: 'boolean' }
    }
  })
}

/** `--chat` alone asks for that chat's own work, seen from its room. */
export function workCommand({ home }: OgeHostContext, args: readonly string[]): number {
  const { values, positionals } = options(args)
  const ref = positionals[0] ?? values.chat
  const db = openToRead(home)
  try {
    const room =
      values.room ??
      (values.chat
        ? db.prepare('SELECT room FROM works_origin WHERE chat = ?').get(values.chat)?.room
        : undefined)
    if (!ref || typeof room !== 'string' || positionals.length > 1) {
      console.error(values.chat && !room ? `oge: no room known for ${values.chat}` : WORK_USAGE)
      return 2
    }
    const { found, text } = answerWork(db, ref, room, values.note ? 'note' : 'context')
    ;(found ? console.log : console.error)(text)
    return found ? 0 : 1
  } finally {
    db.close()
  }
}
