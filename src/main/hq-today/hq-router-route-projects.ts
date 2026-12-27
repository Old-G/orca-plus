// The projects a routed message may belong to, best first: an exact sign, else the model's one answer.
// An offer on the card only — nothing here sends or changes the chat the router picked.
import {
  hqRouteProjectOf,
  hqRouterProjectAnswer,
  hqRouterProjectBody,
  hqRouterSingleTask,
  type HqRouteProject,
  type HqRouterProject
} from '../../shared/hq-router-projects'
import { HQ_ROUTER_JEV_MODEL, HQ_ROUTER_JEV_TIMEOUT_MS } from '../../shared/hq-router'
import { HQ_NOTE_CHANNEL, HQ_ROUTER_TEXT_CHANNEL } from '../../shared/hq-slack-intake'
import type { HqRoute, HqRouterInput } from '../../shared/hq-router-types'
import type { BoardLabels } from '../../shared/hq-project-key'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import type { HqRouterScope } from './hq-router-scope'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { withTimeout } from './hq-router-wait'

export type HqRouterProjectDeps = {
  /** Named by an exact sign (the owner's rule for the place, the one task); the model is not asked then. */
  known: readonly HqRouteProject[]
  /** The room's projects: the model's options, and the names of the chats' own projects. */
  all: readonly HqRouterProject[]
}

/** What one routing learned on the way. */
export type HqRouterRead = {
  lines?: string[]
  veto?: boolean
  message?: Pick<HqRouterInput, 'text' | 'ownText' | 'author' | 'venue'>
  /** The project question went out, answered or not: a message asks it once. */
  asked?: boolean
  projects?: HqRouteProject[]
}

type Jev = ((body: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>) | null

export function hqRouterProjectList(
  pages: readonly HqProjectPage[],
  labels?: Pick<BoardLabels, 'projects' | 'aliases'>
): HqRouterProject[] {
  return pages.map((page) => {
    const slug = page.slug.toLowerCase()
    return {
      slug: page.slug,
      name: labels?.projects[slug] ?? page.title ?? page.slug,
      repoId: page.repoId,
      aliases: labels?.aliases[slug] ?? [],
      about: page.about ?? page.summary ?? null
    }
  })
}

function projectsBySlug(
  all: readonly HqRouterProject[],
  slugs: readonly (string | null | undefined)[]
): HqRouteProject[] {
  const wanted = new Set(slugs.flatMap((slug) => (slug ? [slug.toLowerCase()] : [])))
  return [...wanted].flatMap((slug) => {
    const project = all.find((entry) => entry.slug.toLowerCase() === slug)
    return project ? [hqRouteProjectOf(project)] : []
  })
}

/** The exact signs known before any chat is read; undefined where no project is offered at all. */
export function hqRouterProjectDeps(
  draft: Pick<HqIntakeDraft, 'text' | 'links' | 'newMark'>,
  scope: Pick<HqRouterScope, 'placeProject' | 'watchedLead' | 'focus'>,
  all: readonly HqRouterProject[]
): HqRouterProjectDeps | undefined {
  if (draft.newMark || scope.watchedLead) {
    return undefined
  }
  const byTask = scope.focus?.projects ?? []
  const ofTask =
    byTask.length === 1 && hqRouterSingleTask(draft.text, draft.links) ? byTask[0] : null
  return { known: projectsBySlug(all, [scope.placeProject, ofTask]), all }
}

/** The projects to put into the next request, once per message; marks the question as asked. */
function projectsToAsk(
  read: HqRouterRead,
  deps: HqRouterProjectDeps | undefined
): readonly HqRouterProject[] | undefined {
  if (read.asked || !deps?.all.length || deps.known.length) {
    return undefined
  }
  read.asked = true
  return deps.all
}

/** The request that picks the chat, with the project question in it; the answer stays in `read`. */
export async function askChatAndProjects(
  jev: NonNullable<Jev>,
  read: HqRouterRead,
  deps: { projects?: HqRouterProjectDeps; timeoutMs?: number },
  body: (projects: readonly HqRouterProject[] | undefined) => Record<string, unknown>
): Promise<unknown> {
  const projects = projectsToAsk(read, deps.projects)
  const response = await withTimeout(
    (signal) => jev(body(projects), signal),
    deps.timeoutMs ?? HQ_ROUTER_JEV_TIMEOUT_MS
  )
  read.projects ??= projects && hqRouterProjectAnswer(response, projects)
  return response
}

/** Whether the chat was named by a sign as good as the project's own name. */
function exactChat(draft: Pick<HqIntakeDraft, 'text' | 'links'>, route: HqRoute): boolean {
  if (route.target === 'new' || route.guessedChat) {
    return false
  }
  return (
    route.how === 'thread' ||
    route.how === 'anchor' ||
    (route.how === 'ref' && !!hqRouterSingleTask(draft.text, draft.links))
  )
}

/** The route with its projects. A failed or slow model leaves it as it was. */
export async function withRouteProjects(
  draft: Pick<HqIntakeDraft, 'text' | 'links' | 'newMark'>,
  route: HqRoute,
  read: HqRouterRead,
  deps: { projects?: HqRouterProjectDeps; jev: Jev; timeoutMs?: number },
  dmContext: () => Promise<string[] | undefined>,
  /** The message with its thread, when that is still to be read: on the same clock as the model. */
  lateMessage?: () => Promise<HqRouterRead['message']>
): Promise<HqRoute> {
  const { projects, jev } = deps
  if (!projects || draft.newMark || !read.message) {
    return route
  }
  const own = projectsBySlug(projects.all, [route.project])
  // Why: a thread of an HQ chat is above the rooms, so no project of the room is offered for it.
  if (route.how === 'thread' && own.length === 0) {
    return route
  }
  const exact = exactChat(draft, route) ? own : []
  let found: readonly HqRouteProject[] = exact.length > 0 ? exact : projects.known
  if (found.length === 0 && read.asked) {
    found = read.projects ?? []
  } else if (found.length === 0 && (route.target === 'new' || route.askFirst)) {
    const { message } = read
    const ask = jev ? projectsToAsk(read, projects) : undefined
    if (jev && ask) {
      // Why one clock over both reads: a slow one must not hold the card longer than a chat pick may.
      const response = await withTimeout(async (signal) => {
        const lines = read.lines ?? (await dmContext())
        const input = { ...message, ...(await lateMessage?.()), dmContext: lines, projects: ask }
        return signal.aborted ? null : jev(hqRouterProjectBody(input, HQ_ROUTER_JEV_MODEL), signal)
      }, deps.timeoutMs ?? HQ_ROUTER_JEV_TIMEOUT_MS)
      found = hqRouterProjectAnswer(response, ask)
    }
  } else if (found.length === 0) {
    found = own
  }
  return found.length > 0 ? { ...route, projects: [...found] } : route
}

/** The route with the projects of these slugs, as far as the room has them. */
export function withProjects(
  route: HqRoute,
  projects: HqRouterProjectDeps | undefined,
  slugs: readonly (string | null | undefined)[]
): HqRoute {
  const named = projectsBySlug(projects?.all ?? [], slugs)
  return named.length > 0 ? { ...route, projects: named } : route
}

/** A review made before any chat was weighed: only the project is asked, on the message and its thread. */
export async function reviewWithProjects(
  draft: HqIntakeDraft,
  review: HqRoute,
  deps: { projects?: HqRouterProjectDeps; jev: Jev; timeoutMs?: number },
  readThread: () => Promise<string[] | null> | null
): Promise<HqRoute> {
  const read: HqRouterRead = { message: hqRouterMessage(draft, null) }
  const noLines = async (): Promise<undefined> => undefined
  return withRouteProjects(draft, review, read, deps, noLines, async () =>
    hqRouterMessage(draft, await Promise.resolve(readThread()).catch(() => null))
  )
}

const VENUE = { dm: 'Slack DM', group: 'Slack group DM', channel: 'Slack channel' }

/** The message as every model question reads it: its thread when it has one, who wrote it and where. */
export function hqRouterMessage(
  draft: HqIntakeDraft,
  thread: readonly string[] | null
): NonNullable<HqRouterRead['message']> {
  return {
    text: thread && thread.length > 1 ? thread.join('\n').slice(-3_500) : draft.text,
    ownText: draft.text,
    author: draft.author,
    venue:
      draft.channel === HQ_ROUTER_TEXT_CHANNEL
        ? 'text the owner pasted'
        : draft.channel === HQ_NOTE_CHANNEL
          ? 'a line from the owner’s Notes'
          : VENUE[draft.venue]
  }
}

/** Notes what the card offers. The journal must never cost the owner the card. */
export function noteRouteProjects<T extends HqRoute | null>(
  route: T,
  log: (offered: readonly HqRouteProject[]) => void
): T {
  try {
    log(route?.projects ?? [])
  } catch (error) {
    console.warn('[hq-router] project log failed', error)
  }
  return route
}
