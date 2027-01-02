import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { HqProgressFacts, HqProgressTask } from '../../../../../shared/hq-progress'
import { buildHqProgress } from '../../../../../shared/hq-progress-build'
import {
  hqKnownProject,
  hqProjectNames,
  type HqProgressKnownProject
} from '../../../../../shared/hq-progress-project'
import { HQ_WORK_STANDS } from '../../../../../shared/hq-work-plan'
import type { HqSpace } from '../../../../../shared/hq-spaces'
import type { OgRow } from './og-plus-data'

export type OgCatalog = {
  repos: readonly (HqProgressKnownProject & Parameters<typeof isRepoOnCatalogHost>[0])[]
  spaces: readonly Pick<HqSpace, 'slug' | 'repoIds' | 'projects'>[]
  room: string | null
  pages: readonly { repoId: string; slug: string }[]
}

export type OgWork = {
  key: string
  title: string
  steps: (Pick<HqProgressTask, 'key' | 'stage' | 'group' | 'stalled'> & {
    title: string
    partial: string | null
    evidence: string | null
    note: string | null
    plan: string | null
  })[]
}

const normalize = (name: string) => name.trim().toLowerCase().replace(/[_\s]/g, '-')

export function ogWorkProjects(
  { repos, spaces, room, pages }: OgCatalog,
  facts: HqProgressFacts,
  now: number
): OgRow[] {
  // Index before filtering: a remote twin must not make an ambiguous name look local.
  const names = new Map<string, string | null>()
  const ids = new Set<string>()
  const twins = new Set<string>()
  for (const repo of repos) {
    if (ids.has(repo.id)) {
      twins.add(repo.id)
    }
    ids.add(repo.id)
    const aliases = [
      ...hqProjectNames([repo]).keys(),
      ...pages.filter((p) => p.repoId === repo.id).map((p) => normalize(p.slug))
    ]
    for (const name of aliases) {
      names.set(name, names.has(name) && names.get(name) !== repo.id ? null : repo.id)
    }
  }
  const aliases = pages.flatMap((page) => {
    const repo = repos.find((r) => r.id === page.repoId)
    return repo && names.get(normalize(page.slug)) === repo.id
      ? [{ ...repo, displayName: page.slug }]
      : []
  })
  const known = hqProjectNames([...repos, ...aliases])
  function singleProject(cell?: string | null, assigned?: string | null): string | null {
    // Progress takes the first match. Reject mixed cells and ambiguous aliases before using it.
    const text = (cell ?? '').replaceAll('`', '').trim()
    const main = text.replace(/\([^()]*\)/gu, '')
    if (/[,;+|&→]| [/—–-] | и /u.test(main)) {
      return null
    }
    const match = hqKnownProject(text, known)
    if (!match) {
      return assigned ? singleProject(assigned) : null
    }
    const parts = text.split(/[()\\/,;+|&→]| [/—–-] | и /u)
    const ambiguous = parts.some((part) => {
      const id = names.get(normalize(part))
      return id !== undefined && id !== match.repoId
    })
    return ambiguous ? null : match.repoId
  }
  const progress = buildHqProgress({
    works: facts.works,
    stages: facts.tasks,
    ownChats: facts.chats,
    chats: [],
    projects: [...repos, ...aliases],
    now
  })
  const plans = new Map(facts.works.map((work) => [work.key, work]))
  const own = new Map(facts.chats?.map((chat) => [chat.last, chat]))
  const records = new Map(facts.tasks.map((state) => [state.current.id, state]))
  const result: OgRow[] = []
  for (const project of progress.projects) {
    const repo = repos.find((r) => r.id === project.repoId)
    if (!repo || twins.has(repo.id) || !isRepoOnCatalogHost(repo) || isWslUncPath(repo.path)) {
      continue
    }
    const slug = pages.find((p) => p.repoId === repo.id)?.slug || repo.displayName
    if (names.get(normalize(slug)) !== repo.id) {
      continue
    }
    const assigned = spaces.filter((space) => space.repoIds.includes(repo.id))
    const rooms = assigned.length
      ? assigned
      : spaces.filter((space) =>
          space.projects.some((name) => names.get(normalize(name)) === repo.id)
        )
    if (room && (rooms.length !== 1 || rooms[0].slug !== room)) {
      continue
    }
    const works = new Map<string, OgWork>()
    const reviews: NonNullable<OgRow['reviews']> = []
    for (const task of project.tasks) {
      if (task.stage === 'accepted') {
        continue
      }
      const source = task.press.seen === null ? undefined : records.get(task.press.seen)
      const current = source?.current
      const work = plans.get(task.work)
      let closed = task.closedInPlan
      if (work) {
        const row = work.tasks.find((t) => t.id === task.row)
        if (
          !row ||
          singleProject(row.project, row.chatProject) !== repo.id ||
          (source?.workId && work.workId && source.workId !== work.workId)
        ) {
          continue
        }
        const quiet = work.stateWhy === HQ_WORK_STANDS && !!current
        closed ||= !!work.pathTaken || (work.state === 'done' && !quiet)
      } else {
        const chat = task.chat ? own.get(task.chat) : null
        const owners = [chat?.repoId, source?.chatRepoId].filter((id) => !!id)
        const matches = owners.length
          ? owners.every((id) => id === repo.id)
          : singleProject(source?.chatProject, chat?.project) === repo.id
        if (!task.stage || !matches) {
          continue
        }
        closed ||= !chat || chat.closed
      }
      const title =
        task.title && /\p{L}/u.test(task.title) && task.title !== task.row ? task.title : null
      if (closed || !title) {
        if (task.group === 'owner') {
          reviews.push({
            key: task.key,
            title: title ?? 'Отчёт без названия',
            evidence: current?.evidence ?? null
          })
        }
        continue
      }
      const group: OgWork = works.get(task.work) ?? {
        key: task.work,
        title: work?.title && work.title !== work.key ? work.title : title,
        steps: []
      }
      group.steps.push({
        key: task.key,
        title,
        stage: task.stage,
        group: task.group,
        stalled: task.stalled,
        partial: current?.partial ?? null,
        evidence: current?.evidence ?? null,
        note: current?.note ?? null,
        plan: task.caption?.source === 'plan' ? task.caption.text : null
      })
      works.set(task.work, group)
    }
    if (!works.size && !reviews.length) {
      continue
    }
    result.push({
      id: slug.toLowerCase(),
      project: slug,
      title: slug,
      at: 0,
      badge: reviews.length ? `К решению · ${reviews.length}` : `Дела · ${works.size}`,
      reviews,
      works: [...works.values()]
    })
  }
  return result
}

export function combineProjects(projects: OgRow[], work: OgRow[]): OgRow[] {
  const remaining = new Map(projects.map((row) => [row.id, row]))
  const active = work.map((row) => {
    const existing = remaining.get(row.id)
    remaining.delete(row.id)
    return { ...existing, ...row, body: row.reviews?.[0]?.title ?? row.works?.[0]?.title }
  })
  return [...active, ...remaining.values()]
}
