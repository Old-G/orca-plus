// Custom build (hq-project-grouping): one project key for Headquarters and the Board, read from
// HQ/board-projects.json. Presentation only — a key never routes work or grants anything.

export type BoardLabel = { project: string; label: string }
export type BoardLabels = {
  projects: Record<string, string>
  aliases: Record<string, string[]>
  /** A part's slug → the slug of the project it sits inside (`parts` in board-projects.json). */
  parents: Record<string, string>
  forPlan: (key: string, workspace: string) => BoardLabel | undefined
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 80 && !/[\r\n]/.test(value)
const SLUG = /^[a-z0-9][\w.-]*$/i

/** Presentation only. An alias is never evidence of assignment or permission to route work. */
export function parseBoardLabels(value: unknown, room: string | null): BoardLabels | undefined {
  if (!object(value)) {
    return undefined
  }
  const aliases = new Map<string, string[]>()
  const names = new Map<string, string | null>()
  const parents = new Map<string, string | null>()
  const plans: { prefix: string; space: string; value: BoardLabel }[] = []
  for (const [space, entries] of Object.entries(value)) {
    if ((room !== null && space !== room) || !object(entries)) {
      continue
    }
    for (const [slug, entry] of Object.entries(entries)) {
      if (!SLUG.test(slug) || !object(entry) || !validLabel(entry.label)) {
        continue
      }
      const project = slug.toLowerCase()
      names.set(project, names.has(project) ? null : entry.label.trim())
      if (Array.isArray(entry.aliases)) {
        aliases.set(
          project,
          entry.aliases.filter(validLabel).map((name) => name.trim())
        )
      }
      if (Array.isArray(entry.parts)) {
        for (const part of entry.parts) {
          const child = typeof part === 'string' && SLUG.test(part) ? part.toLowerCase() : ''
          if (child && child !== project) {
            parents.set(
              child,
              parents.has(child) && parents.get(child) !== project ? null : project
            )
          }
        }
      }
      if (object(entry.plans)) {
        for (const [prefix, label] of Object.entries(entry.plans)) {
          if (SLUG.test(prefix) && validLabel(label)) {
            plans.push({ prefix, space, value: { project, label: label.trim() } })
          }
        }
      }
    }
  }
  const projects = Object.fromEntries(
    [...names].flatMap(([key, name]) => (name ? [[key, name]] : []))
  )
  return {
    projects,
    aliases: Object.fromEntries([...aliases].filter(([slug]) => names.get(slug))),
    // One level only: a part that is itself a parent (or a cycle) stays a project of its own.
    parents: Object.fromEntries(
      [...parents].flatMap(([child, parent]) =>
        parent && names.get(parent) && !parents.has(parent) ? [[child, parent]] : []
      )
    ),
    forPlan(key, workspace) {
      const slug = key.replace(/^\d{4}-\d{2}-\d{2}-/, '')
      const matches = plans.filter(
        ({ space, prefix, value }) =>
          (space === workspace || workspace === '_all' || workspace === '_unassigned') &&
          names.get(value.project) &&
          (slug === prefix || slug.startsWith(`${prefix}-`))
      )
      return matches.length === 1 ? matches[0].value : undefined
    }
  }
}

export type ProjectIdentity = { key: string; label: string }
export type ProjectIndex = {
  projects: Readonly<Record<string, string>>
  parents?: Readonly<Record<string, string>>
  forPlan?: BoardLabels['forPlan']
}

export const UNSORTED_PROJECT: ProjectIdentity = { key: 'project:_unsorted', label: 'Unsorted' }

/** The project a slug belongs to: its own entry, or the entry of the project it is a part of. */
export function boardProjectOf(index: ProjectIndex, slug: string | null | undefined) {
  const own = slug?.trim().toLowerCase()
  if (!own) {
    return undefined
  }
  const parent = index.parents && Object.hasOwn(index.parents, own) ? index.parents[own] : own
  for (const candidate of [parent, own]) {
    if (Object.hasOwn(index.projects, candidate)) {
      return { key: `project:${candidate}`, label: index.projects[candidate] }
    }
  }
  return undefined
}

/**
 * Plan prefix, then the project the card sits in (a part counts as its parent). A plan card whose
 * lead lives in HQ itself or nowhere goes to «Unsorted»; the other cards of the HQ repo form one «HQ»
 * group; a card of a repo that is not in board-projects.json returns nothing, so it keeps its own
 * name. The room is never part of the key.
 */
export function resolveProjectIdentity(
  index: ProjectIndex,
  card: {
    plan?: string | null
    room?: string | null
    project?: string | null
    hqProject?: string | null
  }
): ProjectIdentity | undefined {
  const planned = card.plan ? index.forPlan?.(card.plan, card.room || '_all') : undefined
  const found = boardProjectOf(index, planned?.project) ?? boardProjectOf(index, card.project)
  if (found) {
    return found
  }
  const name = card.project?.trim() ?? ''
  const project = name.toLowerCase()
  const home = !!project && project === card.hqProject?.trim().toLowerCase()
  if (card.plan && (!project || project.startsWith('_') || home)) {
    return UNSORTED_PROJECT
  }
  return home ? { key: 'project:_hq', label: name } : undefined
}
