// Custom build (one lead per project, owner 22.12): whose lead a chat is, wherever its tab lives. One rule
// for the Board's button and for the router, so neither starts a second lead of the same project.
import type { BoardLabels } from './hq-project-key'

/** The project on record for a lead: its plan's, else its session's. A chat's title is never a record. */
export function recordedLeadProject<T>(
  find: (slug: string) => T | undefined,
  lead: { plan?: string | null; session?: string | null }
): T | undefined {
  return (
    (lead.plan ? find(lead.plan) : undefined) ?? (lead.session ? find(lead.session) : undefined)
  )
}

/** The one project of a lead's open plans in `room`; undefined: they name none; null: two, or another room's. */
export function planLeadProject(
  board: Pick<BoardLabels, 'forPlan'> | undefined,
  planFiles: readonly string[],
  room: string
): string | null | undefined {
  const named = new Set<string>()
  for (const file of planFiles) {
    const key = file.replace(/\.md$/, '')
    // Why read twice: a prefix two rooms share names no project, and one room alone would not show that.
    const project = board?.forPlan(key, '_all')?.project
    if (project) {
      named.add(board?.forPlan(key, room)?.project === project ? project : '')
    }
  }
  const [only] = named
  return named.size > 1 || only === '' ? null : only
}

/** 'own' — it leads this very project; 'part' — a part shown inside it; null — someone else's lead. */
export function leadsProjectAs(
  leadProject: string | undefined,
  project: string,
  parents: BoardLabels['parents'] | undefined
): 'own' | 'part' | null {
  const own = leadProject?.toLowerCase()
  if (!own) {
    return null
  }
  const target = project.toLowerCase()
  if (own === target) {
    return 'own'
  }
  return parents && Object.hasOwn(parents, own) && parents[own] === target ? 'part' : null
}
