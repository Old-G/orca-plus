import type { HqChatLinksResult } from '../../../shared/hq-chat-links'
import type { BoardLabels } from '../../hq-today/hq-board-labels'
import { uniqueContinuation } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'

/** A plan names a single lead in its own room. Ambiguous assignments fall back to the tab title. */
export function boardLeadTitles(
  core: PulseCore,
  room: string | null,
  board?: BoardLabels
): NonNullable<HqChatLinksResult['leadTitles']> {
  const rows = core.db
    .prepare(`SELECT COALESCE(r.lead,w.lead) AS id, w.room, p.title, p.key
    FROM hq_work w JOIN works p ON w.plan_key=p.key
    LEFT JOIN hq_work_roles r ON w.work_id=r.work_id AND w.room=r.room AND w.lead=r.original
      AND EXISTS(SELECT 1 FROM hq_members m WHERE m.work_id=w.work_id AND m.session=r.lead)
    JOIN sessions s ON s.session_id=COALESCE(r.lead,w.lead) AND s.workspace=w.room
    WHERE p.gone_at IS NULL AND p.state!='done' AND (? IS NULL OR w.room=? OR w.room='_all') ORDER BY p.key`)
    .all(room, room)
  const labels = new Map<string, { workspace: string; title: string } | null>()
  for (const row of rows) {
    const id = uniqueContinuation(core, String(row.id))
    if (id) {
      labels.set(
        id,
        labels.has(id)
          ? null
          : {
              workspace: String(row.room),
              title: String(row.title).slice(0, 240),
              ...board?.forPlan(String(row.key), String(row.room))
            }
      )
    }
  }
  return [...labels].flatMap(([sessionId, label]) => (label ? [{ sessionId, ...label }] : []))
}
