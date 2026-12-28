import { recordedLeadProject } from '../../../../../shared/hq-project-leads'
import type { HqChatRole } from '../../../../../shared/hq-chat-role'
import { hqPlusChatIsIdle, hqPlusChatWaitingLabel } from './hq-plus-chats'
import { hqChatLeadRoleByName, type HqChatItem } from '../hq/hq-chat-list'
import type { HqPlusWorkActions } from './HqPlusWork'
import type { HqPlusWorkRun } from './hq-plus-work-view'

export type BoardProject = {
  repoId: string
  slug: string
  name: string
  runs: HqPlusWorkRun[]
  /** Names and slugs of the part repos shown in this block, for search. */
  folded?: string[]
  /** The part repos themselves: their goals stand beside this block. */
  partIds?: string[]
  /** Its lead is open in HQ on an unfinished plan: the router hands work to it, so no second one starts. */
  ledFromHq?: true
}

type LeadPlan = { project?: string; label?: string; title: string; displayOnly?: true }

/** A lead's plan may name a different project from the checkout that hosts its chat. */
export function hqPlusBoardProjects({
  hqRepoId,
  aliases,
  parts,
  repos,
  slugs,
  labels,
  plans,
  sessions,
  runs,
  room,
  roomOfRepo
}: {
  hqRepoId?: string
  aliases?: Record<string, string[]>
  /** A part's slug → its parent project's slug; the part's runs show in the parent's block. */
  parts?: Record<string, string>
  repos: readonly { id: string; displayName: string }[]
  slugs: ReadonlyMap<string, string>
  labels?: Record<string, string>
  plans: ReadonlyMap<string, LeadPlan>
  sessions: ReadonlyMap<
    string,
    { project: string | null; name?: string | null; role?: HqChatRole | null }
  >
  runs: readonly HqPlusWorkRun[]
  room: string | null
  roomOfRepo: ReadonlyMap<string, string>
}): BoardProject[] {
  const projects = new Map<string, BoardProject>()
  const bySlug = new Map<string, BoardProject>()
  const duplicates = new Set<string>()
  for (const repo of repos) {
    const slug = slugs.get(repo.id) ?? repo.displayName
    const label = labels?.[slug.toLowerCase()]
    const name = (typeof label === 'string' && label.trim()) || repo.displayName
    const project = { repoId: repo.id, slug, name, runs: [] }
    projects.set(repo.id, project)
    if (slugs.has(repo.id) && (!room || (roomOfRepo.get(repo.id) ?? room) === room)) {
      const key = slug.toLowerCase()
      if (bySlug.has(key)) {
        duplicates.add(key)
      }
      bySlug.set(key, project)
    }
  }
  duplicates.forEach((key) => bySlug.delete(key))
  // A part repo folds into its parent only when that parent is on screen with a unique slug.
  const folded = new Map<string, BoardProject>()
  for (const repo of repos) {
    const slug = slugs.get(repo.id)?.toLowerCase()
    const own = projects.get(repo.id)
    const parent =
      slug && own && parts && Object.hasOwn(parts, slug) && bySlug.get(slug) === own
        ? bySlug.get(parts[slug])
        : undefined
    if (parent && parent !== own) {
      folded.set(repo.id, parent)
      parent.partIds = [...(parent.partIds ?? []), repo.id]
      parent.folded = [...(parent.folded ?? []), repo.displayName, slugs.get(repo.id) ?? '']
    }
  }
  const led = new Set<HqPlusWorkRun>()
  const home = (project: BoardProject) => folded.get(project.repoId) ?? project
  for (const run of runs) {
    const head = run.hub ?? run.rows[0]?.item
    if (!head) {
      continue
    }
    const sessionId =
      (!run.hub && run.leadSession) || (head.kind === 'chat' ? head.tab.entityId : null)
    const plan = sessionId ? plans.get(sessionId) : undefined
    const session = sessionId ? sessions.get(sessionId) : undefined
    const named = (slug?: string | null) => (slug ? bySlug.get(slug.toLowerCase()) : undefined)
    const assigned = recordedLeadProject(named, { plan: plan?.project, session: session?.project })
    const inferred =
      run.hub &&
      head.repoId === hqRepoId &&
      (!assigned || assigned.repoId === hqRepoId) &&
      !plan?.project
        ? projectFromHeading(
            [
              plan?.title,
              head.kind === 'chat' ? head.tab.customLabel : null,
              head.card?.conversationName,
              session?.name,
              head.kind === 'chat' ? head.tab.label : null
            ],
            bySlug,
            aliases,
            home
          )
        : undefined
    const picked = inferred ?? assigned ?? projects.get(head.repoId)
    const project = picked && home(picked)
    if (project) {
      project.runs.push(run)
      const planned = plan && !plan.displayOnly ? 'lead' : null
      const role = session?.role ?? planned ?? hqChatLeadRoleByName(head)
      // Why not a part's: the block is its parent's, and so is the lead that goes first.
      if (run.hub && role === 'lead' && picked === project) {
        led.add(run)
      }
      const leads = run.hub && plan && !plan.displayOnly && (session?.role ?? 'lead') === 'lead'
      if (leads && head.repoId === hqRepoId && picked === assigned) {
        project.ledFromHq = true
      }
    } else {
      // The dashboard can still hold a tab while the sidebar reloads.
      projects.set(head.repoId, {
        repoId: head.repoId,
        slug: head.projectName,
        name: head.projectName,
        runs: [run]
      })
    }
  }
  for (const project of projects.values()) {
    project.runs.sort((a, b) => Number(led.has(b)) - Number(led.has(a)))
  }
  return [...projects.values()]
    .filter(({ repoId }) => !folded.has(repoId))
    .filter(({ repoId, runs }) => runs.length || !room || (roomOfRepo.get(repoId) ?? room) === room)
    .sort((a, b) => Number(!!b.runs.length) - Number(!!a.runs.length))
}

function words(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// A heading is a display hint only. Never alter the tab, launch destination, or team membership.
function projectFromHeading(
  titles: (string | null | undefined)[],
  projects: Map<string, BoardProject>,
  aliases: Record<string, string[]> = {},
  fold: (project: BoardProject) => BoardProject = (project) => project
) {
  const headings = titles.flatMap((title) =>
    title && !/^orca\+\s*·/iu.test(title)
      ? [
          `${words(title.replace(/^\s*(?:\[Image #\d+\]\s*)+/i, '')).replace(/^(?:t\d+[a-z]* |lead |лид )+/u, '')} `
        ]
      : []
  )
  const matches = new Set<BoardProject>()
  for (const [slug, project] of projects) {
    const names = [slug, project.name, ...(Object.hasOwn(aliases, slug) ? aliases[slug] : [])]
    for (const name of names) {
      const prefix = words(name)
      if (prefix.length >= 3 && headings.some((title) => title.startsWith(`${prefix} `))) {
        matches.add(fold(project))
      }
    }
  }
  return matches.size === 1 ? [...matches][0] : undefined
}

/** What the search knows a lead by. */
export function hqPlusRunNames(
  { hub }: Pick<HqPlusWorkRun, 'hub'>,
  actions: Pick<HqPlusWorkActions, 'leadLabelOf' | 'planTitleOf' | 'nameOf'>
): string[] {
  if (!hub) {
    return []
  }
  return [
    actions.leadLabelOf?.(hub),
    actions.planTitleOf?.(hub),
    hub.card?.conversationName,
    ...(hub.kind === 'chat'
      ? [hub.tab.customLabel, hub.tab.label, actions.nameOf(hub.tab.entityId)]
      : [])
  ].filter((name): name is string => !!name)
}

export function boardSections(
  projects: readonly BoardProject[],
  needle: string,
  actions: HqPlusWorkActions,
  urgent: (item: HqChatItem) => boolean
) {
  const shown = projects.filter(
    ({ name, slug, runs, folded }) =>
      !needle ||
      [name, slug, ...(folded ?? []), ...runs.flatMap((run) => hqPlusRunNames(run, actions))].some(
        (text) => text.toLowerCase().includes(needle)
      )
  )
  if (needle) {
    return { active: shown, other: [] }
  }
  const busy = (project: BoardProject): boolean =>
    project.runs.some((run) =>
      run.rows.some(
        ({ item }) =>
          item.group === 'working' ||
          (item.group === 'quiet' && !hqPlusChatIsIdle(item, actions.now)) ||
          hqPlusChatWaitingLabel(item, item.card?.lastAgentMessage) ||
          item.group === 'needs' ||
          actions.activePlanOf?.(item) ||
          actions.isWaiting?.(item) ||
          actions.ownerWaitOf?.(item) ||
          actions.statusOf?.(item) ||
          actions.waitOf(item) ||
          actions.draftOf?.(item)?.trim() ||
          urgent(item)
      )
    )
  // Owner 22.12: an open chat's card always shows; signs of work only order the projects.
  const open = shown.filter(({ runs }) => runs.length > 0)
  return {
    active: [...open.filter(busy), ...open.filter((project) => !busy(project))],
    other: shown.filter(({ runs }) => runs.length === 0)
  }
}
