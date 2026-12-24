import type { OgeLink } from '../../kernel/contract'
import type { OgeRow, OgeTx } from '../../store/oge-tx'

export type DecisionNote = {
  id: string
  project: string | null
  title: string
  body: string
  at: number
}

// отмен(я|и)…, замен(я|и)…, вместо: the newer decision itself says that an older one no longer holds.
const SAYS_REPLACES =
  /(?<!\p{L})(?:\u043e\u0442\u043c\u0435\u043d[\u044f\u0438]|\u0437\u0430\u043c\u0435\u043d[\u044f\u0438]|\u0432\u043c\u0435\u0441\u0442\u043e|cancels?|replaces?|supersedes?|instead of)/iu
const TASK = /\b[A-Z]{2,}-\d+\b/g
// Why half: below it two decisions of one task about different things begin to match.
const SAME_SUBJECT = 0.5
const MIN_SHARED_WORDS = 2

/** Word beginnings, so that an inflected word is still the same one. */
const words = (text: string): Set<string> =>
  new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((word) => word.slice(0, 5)))
const project = (name: string | null): string => (name ?? '').toLowerCase().replace(/[-_]/g, '')

/** Does `newer` replace `older`? Only by its own words or an identical title; sharing a task is not enough. */
export function replacesDecision(newer: DecisionNote, older: DecisionNote): boolean {
  if (newer.id === older.id || newer.at <= older.at) {
    return false
  }
  if (project(newer.project) !== project(older.project)) {
    return false
  }
  if (newer.title.trim().toLowerCase() === older.title.trim().toLowerCase()) {
    return true
  }
  const text = `${newer.title}\n${newer.body}`
  if (!SAYS_REPLACES.test(text)) {
    return false
  }
  const olderTasks: string[] = `${older.title}\n${older.body}`.match(TASK) ?? []
  const tasks: string[] = text.match(TASK) ?? []
  if (olderTasks.length > 0 && tasks.length > 0 && !tasks.some((id) => olderTasks.includes(id))) {
    return false
  }
  const subject = words(older.title)
  const said = words(text)
  const shared = [...subject].filter((word) => said.has(word)).length
  return shared >= MIN_SHARED_WORDS && shared / subject.size >= SAME_SUBJECT
}

const replaces = (newer: string, older: string, at: number): OgeLink => ({
  from: { type: 'approval', id: newer },
  rel: 'replaces',
  to: { type: 'approval', id: older },
  at
})
const noteOf = (row: OgeRow): DecisionNote => ({
  id: String(row.id),
  project: row.project === null ? null : String(row.project),
  title: String(row.title ?? ''),
  body: String(row.body ?? ''),
  at: Number(row.at)
})

/** Links every decision to the older ones it replaces. */
export function linkDecisions(tx: OgeTx): void {
  const notes = tx.all('SELECT * FROM works_decision ORDER BY at, id').map(noteOf)
  tx.setLinks(
    'works:decisions',
    notes.flatMap((newer) =>
      notes
        .filter((older) => replacesDecision(newer, older))
        .map((older) => replaces(newer.id, older.id, newer.at))
    )
  )
}

/** In one thread the owner's later choice of a chat replaces the one before. */
export function linkChoices(tx: OgeTx, thread: string): void {
  const choices = tx.all(
    "SELECT id, decided_at FROM approval WHERE kind = 'choice' AND target = ? ORDER BY decided_at, id",
    thread
  )
  tx.setLinks(
    `works:choices:${thread}`,
    choices
      .slice(1)
      .map((row, i) => replaces(String(row.id), String(choices[i]!.id), Number(row.decided_at)))
  )
}

/** What replaced this decision or choice; null while it still holds. */
export function replacedBy(tx: OgeTx, id: string): string | null {
  const row = tx.all(
    `SELECT from_id FROM link WHERE to_type = 'approval' AND to_id = ? AND rel = 'replaces' ORDER BY at DESC LIMIT 1`,
    id
  )[0]
  return row ? String(row.from_id) : null
}
