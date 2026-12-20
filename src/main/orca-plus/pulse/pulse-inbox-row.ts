import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { PulseInboxAction, PulseInboxItem } from '../../../shared/pulse-types'
import { integer, oneOf, optionalInteger, optionalText, text } from './pulse-row-fields'
const URGENCIES = ['normal', 'urgent'] as const

function readActions(raw: string): PulseInboxAction[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.flatMap((entry: unknown) => {
      const id: unknown = entry && typeof entry === 'object' ? Reflect.get(entry, 'id') : null
      const label: unknown = entry && typeof entry === 'object' ? Reflect.get(entry, 'label') : null
      return typeof id === 'string' && typeof label === 'string' ? [{ id, label }] : []
    })
  } catch {
    return []
  }
}

export function toItem(row: SqliteRow): PulseInboxItem {
  return {
    id: text(row, 'id'),
    kind: text(row, 'kind'),
    title: text(row, 'title'),
    body: optionalText(row, 'body'),
    urgency: oneOf(row, 'urgency', URGENCIES),
    refKind: optionalText(row, 'ref_kind'),
    refId: optionalText(row, 'ref_id'),
    actions: readActions(text(row, 'actions')),
    dedupeKey: optionalText(row, 'dedupe_key'),
    createdAt: integer(row, 'created_at'),
    readAt: optionalInteger(row, 'read_at'),
    doneAt: optionalInteger(row, 'done_at'),
    doneAction: optionalText(row, 'done_action')
  }
}
