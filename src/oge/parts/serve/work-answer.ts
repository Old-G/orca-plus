import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OgeTx } from '../../store/oge-tx'
import { workContext } from './work-context'
import { startNote } from './work-note'

export type AnswerForm = 'context' | 'note'
export type WorkAnswer = { found: boolean; text: string }

/** Opens OGE's own base so that nothing can be written through it. */
export function openToRead(home: string): DatabaseSync {
  const path = join(home, 'oge.db')
  if (!existsSync(path)) {
    throw new Error(`oge: no base at ${path}, OGE has not run yet`)
  }
  // Why not readOnly: SQLite cannot open a WAL base that way while OGE itself is not running.
  const db = new DatabaseSync(path, { timeout: 5000 })
  db.exec('PRAGMA query_only = ON; PRAGMA cache_size = -2048')
  return db
}

/** The very text that both the command and MCP give. */
export function answerWork(
  db: DatabaseSync,
  ref: string,
  room: string,
  form: AnswerForm
): WorkAnswer {
  const context = workContext(new OgeTx(db, 'serve'), ref, room)
  if (!context) {
    return { found: false, text: `No work "${ref}" in the room "${room}".` }
  }
  return {
    found: true,
    text: form === 'note' ? startNote(context) : JSON.stringify(context, null, 2)
  }
}
