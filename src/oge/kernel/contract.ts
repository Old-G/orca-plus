// OGE's data contract: nine tables. No files, no network, no database here.

export const OGE_ENTITIES = [
  'work',
  'chat',
  'message',
  'person',
  'wait',
  'approval',
  'evidence'
] as const
export type OgeEntity = (typeof OGE_ENTITIES)[number]

/** What a link may point at: a contract row, a channel thread (its conversation key) or a plan row. */
export const OGE_LINK_ENDS = [...OGE_ENTITIES, 'thread', 'row'] as const
export type OgeLinkEnd = (typeof OGE_LINK_ENDS)[number]

export const OGE_RELATIONS = [
  'belongs_to',
  'continues',
  'answers',
  'waits_for',
  'replaces',
  'checked_by',
  'launched',
  'handed_to',
  'decision_on',
  'source_of'
] as const
export type OgeRelation = (typeof OGE_RELATIONS)[number]

export type OgeRef = { type: OgeLinkEnd; id: string }
export type OgeLink = { from: OgeRef; rel: OgeRelation; to: OgeRef; at: number }

export type OgeValue = string | number | null
export type OgeFields = Record<string, OgeValue>

export type OgeEvent = {
  seq: number
  at: number
  actor: string
  kind: string
  entity: string
  entityId: string
  payload: Record<string, unknown>
}

/** Columns that move all the time: written, but no event for them alone. */
export const OGE_QUIET_COLUMNS: ReadonlySet<string> = new Set(['last_activity_at', 'updated_at'])
