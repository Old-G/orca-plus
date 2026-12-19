import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

type BoardLabel = { project: string; label: string }
export type BoardLabels = {
  projects: Record<string, string>
  aliases: Record<string, string[]>
  forPlan: (key: string, workspace: string) => BoardLabel | undefined
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const validLabel = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= 80 && !/[\r\n]/.test(value)

/** Presentation only. An alias is never evidence of assignment or permission to route work. */
export function parseBoardLabels(value: unknown, room: string | null): BoardLabels | undefined {
  if (!object(value)) {
    return undefined
  }
  const aliases = new Map<string, string[]>()
  const names = new Map<string, string | null>()
  const plans: { prefix: string; space: string; value: BoardLabel }[] = []
  for (const [space, entries] of Object.entries(value)) {
    if ((room !== null && space !== room) || !object(entries)) {
      continue
    }
    for (const [slug, entry] of Object.entries(entries)) {
      if (!/^[a-z0-9][\w.-]*$/i.test(slug) || !object(entry) || !validLabel(entry.label)) {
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
      if (object(entry.plans)) {
        for (const [prefix, label] of Object.entries(entry.plans)) {
          if (/^[a-z0-9][\w.-]*$/i.test(prefix) && validLabel(label)) {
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

export async function readBoardLabels(root: string | null | undefined, room: string | null) {
  if (!root) {
    return undefined
  }
  try {
    const text = await readFile(join(root, 'board-projects.json'), 'utf8')
    return parseBoardLabels(JSON.parse(text), room)
  } catch {
    return undefined
  }
}
