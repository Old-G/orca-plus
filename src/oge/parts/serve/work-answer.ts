import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OgeTx } from '../../store/oge-tx'
import { workContext } from './work-context'
import { startNote } from './work-note'
import { roomOfChat } from './work-room'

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

/**
 * The very text that both the command and MCP give. The room is the one on record for the asking chat, never one
 * it names itself. Without `ref`: that chat's own work.
 */
export function answerWork(
  db: DatabaseSync,
  chat: string,
  ref: string | undefined,
  form: AnswerForm
): WorkAnswer {
  const tx = new OgeTx(db, 'serve')
  const room = roomOfChat(tx, chat)
  if (room === null) {
    return { found: false, text: `OGE has no room on record for the chat "${chat}".` }
  }
  const context = workContext(tx, ref ?? chat, room)
  if (!context) {
    return { found: false, text: `No work "${ref ?? chat}" in the room "${room}".` }
  }
  return {
    found: true,
    text: form === 'note' ? startNote(context) : JSON.stringify(context, null, 2)
  }
}
