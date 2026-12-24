import type { OgeTx } from '../../store/oge-tx'
import { EVERY_ROOM } from '../serve/work-room'
import { placeChat } from './work-events'
import { fact } from './work-sources'

export type StartedChat = {
  /** The conversation's id: Orca+ lists the same chat under it, so there is one row for both. */
  chat: string
  task: string
  role: 'lead' | 'worker'
  work: string | null
  launchedBy: string | null
  cwd: string
}

/** Nobody reads letters to this chat any more, whatever Orca+ shows. A row Orca+ filled in stays as it is. */
export function closeStartedChat(tx: OgeTx, chat: string): void {
  tx.all('INSERT INTO works_over VALUES (?, ?) ON CONFLICT DO NOTHING', chat, tx.now())
  const row = tx.get('chat', chat)
  if (row && row.host !== 'orca' && row.closed_at === null) {
    tx.put('chat', chat, { state: 'closed', closed_at: tx.now() })
  }
}

/** A chat OGE itself started has its row and its work at once. What Orca+ knows of it is never overwritten. */
export function placeStartedChat(tx: OgeTx, started: StartedChat): void {
  const { chat, task, role, work, launchedBy, cwd } = started
  const at = tx.now()
  if (!tx.get('chat', chat)) {
    tx.put('chat', chat, { role, parent_id: launchedBy, cwd, opened_at: at, last_activity_at: at })
  }
  const room = work
    ? tx.all('SELECT room FROM works_plan WHERE work_id = ?', work)[0]?.room
    : undefined
  fact(
    tx,
    'origin',
    chat,
    'INSERT INTO works_origin (chat, launched_by, at, room) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
    chat,
    launchedBy,
    at,
    // Why not the room above all: it sees every work, and only Orca+ may say a chat sits there.
    typeof room === 'string' && room !== EVERY_ROOM ? room : null
  )
  if (work) {
    fact(
      tx,
      'lock',
      chat,
      'INSERT INTO works_lock VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
      chat,
      work,
      `dispatch:${task}`,
      at
    )
  }
  placeChat(tx, chat)
}
