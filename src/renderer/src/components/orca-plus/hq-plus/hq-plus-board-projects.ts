import type { HqPlusWorkRun } from './hq-plus-work-view'

export type BoardProject = {
  repoId: string
  slug: string
  name: string
  runs: HqPlusWorkRun[]
}

type LeadPlan = { project?: string; label?: string; title: string }

/** A lead's plan may name a different project from the checkout that hosts its chat. */
export function hqPlusBoardProjects({
  repos,
  slugs,
  labels,
  plans,
  sessions,
  runs,
  room,
  roomOfRepo
}: {
  repos: readonly { id: string; displayName: string }[]
  slugs: ReadonlyMap<string, string>
  labels?: Record<string, string>
  plans: ReadonlyMap<string, LeadPlan>
  sessions: ReadonlyMap<string, { project: string | null }>
  runs: readonly HqPlusWorkRun[]
  room: string | null
  roomOfRepo: ReadonlyMap<string, string>
}): BoardProject[] {
  const projects = new Map<string, BoardProject>()
  const bySlug = new Map<string, BoardProject>()
  for (const repo of repos) {
    const slug = slugs.get(repo.id) ?? repo.displayName
    const label = labels?.[slug.toLowerCase()]
    const name = (typeof label === 'string' && label.trim()) || repo.displayName
    const project = { repoId: repo.id, slug, name, runs: [] }
    projects.set(repo.id, project)
    if (slugs.has(repo.id) && (!room || (roomOfRepo.get(repo.id) ?? room) === room)) {
      bySlug.set(slug.toLowerCase(), project)
    }
  }
  for (const run of runs) {
    const head = run.hub ?? run.rows[0]?.item
    if (!head) {
      continue
    }
    const sessionId = run.leadSession ?? (head.kind === 'chat' ? head.tab.entityId : null)
    const slug = sessionId
      ? (plans.get(sessionId)?.project ?? sessions.get(sessionId)?.project)
      : null
    const project = (slug && bySlug.get(slug.toLowerCase())) || projects.get(head.repoId)
    if (project) {
      project.runs.push(run)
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
  return [...projects.values()]
    .filter(({ repoId, runs }) => runs.length || !room || (roomOfRepo.get(repoId) ?? room) === room)
    .sort((a, b) => Number(!!b.runs.length) - Number(!!a.runs.length))
}
