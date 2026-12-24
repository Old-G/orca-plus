import { parseClickUpWaitingRef } from '../../../shared/hq-clickup-waiting-source'
import type { PulseSource } from '../../read-orca/pulse-source'

/** Orca+ files a ClickUp task under its inner id or under `DEV-N`; an approval holds both, as ClickUp gave them.
 *  Never by a title: one may begin with the id of another task. */
export const TASK_IDS: PulseSource = {
  name: 'works_task_ids',
  from: 'decisions t',
  columns: `t.decided_at, json_extract(t.context, '$.taskId') AS task,
    json_extract(t.context, '$.taskUrl') AS url`,
  where: `json_extract(t.context, '$.taskId') IS NOT NULL AND json_extract(t.context, '$.taskUrl') IS NOT NULL`,
  changedSince: 't.decided_at >= :since',
  apply: (row, tx) => {
    const ref = parseClickUpWaitingRef(String(row.url))
    if (!ref || !('taskRef' in ref) || ref.taskRef === String(row.task)) {
      return
    }
    const [from, to] = [`clickup:${ref.taskRef}`, `clickup:${row.task}`]
    tx.setLinks(`task-ids:${from}:${to}`, [
      {
        from: { type: 'thread', id: from },
        rel: 'belongs_to',
        to: { type: 'thread', id: to },
        at: Number(row.decided_at)
      }
    ])
  }
}
