// The project a message belongs to: asked in the same Decisions API request as the chat, kept on the route
// as an offer for the card. It never sends anything. No runtime imports beyond the router's own shared files.
import { hqRouterJevState } from './hq-router-dm-context'
import { hqRouterRefs } from './hq-router-refs'
import type { HqRouterInput } from './hq-router-types'

/** A project of the message's room as the model reads it. */
export type HqRouterProject = {
  slug: string
  name: string
  repoId: string
  aliases: readonly string[]
  about: string | null
}

/** One offered project, best first; `share` is the model's, null when an exact sign named it. */
export type HqRouteProject = { slug: string; name: string; repoId: string; share: number | null }

export const HQ_ROUTER_PROJECTS_MAX = 3
const NONE = 'none'
const ABOUT_CHARS = 500
const SHORT_MESSAGE_CHARS = 300

export const HQ_ROUTER_PROJECT_RULES = [
  "Which of the engineering manager's projects is the message «incoming» about? Each option is a project:",
  'its name, its other names and what it does. Signals, strongest first: 1. The message names the project,',
  'one of its other names, or a system or page that belongs to it. 2. The work it asks for is what the',
  'project does. When «dm_last_24h» is given, the message continues that conversation: take its subject from',
  'there. A person’s name alone cannot identify the project. Nothing fits: "none".'
].join(' ')

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

function projectLine(project: HqRouterProject): string {
  const names = [project.slug, ...project.aliases].filter((name) => name !== project.name)
  return [
    project.name,
    names.length > 0 ? `also: ${[...new Set(names)].join(', ')}` : '',
    oneLine(project.about ?? '').slice(0, ABOUT_CHARS)
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The `project` question of a Decisions API body; nothing when there is no project to choose from. */
export function hqRouterProjectQuestion(
  projects: readonly HqRouterProject[] | undefined
): Record<string, unknown> {
  if (!projects?.length) {
    return {}
  }
  const criteria: Record<string, string> = {}
  projects.forEach((project, index) => {
    criteria[String(index + 1)] = projectLine(project)
  })
  criteria[NONE] = 'None of these projects'
  return { project: { type: 'choice', instructions: HQ_ROUTER_PROJECT_RULES, criteria } }
}

/** The project question by itself, for a message whose chat no model is asked about. */
export function hqRouterProjectBody(
  input: Pick<HqRouterInput, 'text' | 'venue' | 'author' | 'dmContext' | 'projects'>,
  model: string
): Record<string, unknown> {
  return {
    model,
    state: hqRouterJevState(input),
    questions: hqRouterProjectQuestion(input.projects)
  }
}

export function hqRouteProjectOf(
  project: HqRouterProject,
  share: number | null = null
): HqRouteProject {
  return { slug: project.slug, name: project.name, repoId: project.repoId, share }
}

const field = (raw: unknown, key: string): unknown =>
  raw && typeof raw === 'object' ? Reflect.get(raw, key) : undefined

/** Up to three projects, the model's pick first; empty when it chose none or answered nothing usable. */
export function hqRouterProjectAnswer(
  response: unknown,
  projects: readonly HqRouterProject[]
): HqRouteProject[] {
  const answer = field(field(response, 'answers'), 'project')
  const choice = String(field(answer, 'choice') ?? '')
  const at = (key: string) => (/^\d+$/.test(key) ? projects[Number(key) - 1] : undefined)
  const pick = at(choice)
  if (!pick) {
    return []
  }
  const raw = field(answer, 'probabilities')
  const shares = new Map<HqRouterProject, number>()
  for (const [key, value] of raw && typeof raw === 'object' ? Object.entries(raw) : []) {
    const project = at(key)
    const share = Number(value)
    if (project && Number.isFinite(share) && share > 0) {
      shares.set(project, share)
    }
  }
  const others = [...shares.keys()]
    .filter((project) => project !== pick)
    .sort((a, b) => (shares.get(b) ?? 0) - (shares.get(a) ?? 0))
  return [pick, ...others]
    .slice(0, HQ_ROUTER_PROJECTS_MAX)
    .map((project) => hqRouteProjectOf(project, shares.get(project) ?? null))
}

/** The one task a short message is about. A long text, or one that names several, is about more than it. */
export function hqRouterSingleTask(text: string, links: readonly string[] = []): string | null {
  const { tasks } = hqRouterRefs([text, ...links].join('\n'))
  const words = oneLine(text.replace(/https?:\/\/\S+/g, ' '))
  return tasks.length === 1 && words.length <= SHORT_MESSAGE_CHARS ? tasks[0] : null
}

/** A stored route's projects back, spread into the route; nothing for a route made before them. */
export function hqRouteProjectsField(raw: unknown): { projects?: HqRouteProject[] } {
  const projects = (Array.isArray(raw) ? raw : []).flatMap((entry: unknown) => {
    const [slug, name, repoId, share] = ['slug', 'name', 'repoId', 'share'].map((key) =>
      field(entry, key)
    )
    return typeof slug === 'string' && slug && typeof repoId === 'string' && repoId
      ? [
          {
            slug,
            name: typeof name === 'string' && name ? name : slug,
            repoId,
            share: typeof share === 'number' && Number.isFinite(share) ? share : null
          }
        ]
      : []
  })
  return projects.length > 0 ? { projects: projects.slice(0, HQ_ROUTER_PROJECTS_MAX) } : {}
}
