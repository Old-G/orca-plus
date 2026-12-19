import { createHash } from 'node:crypto'
import type { HqSession } from '../../shared/hq-journal'
import type { IntakeConnection } from '../../shared/hq-intake-event'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import type { HqIntake } from '../../shared/hq-slack-intake'
import type { HqSpacePlacing } from './hq-spaces'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'

export type RouterPlace = Pick<HqIntake, 'channel' | 'ts' | 'threadTs' | 'authorSlackId'> & {
  permalink?: string | null
  sourceAccount?: string
  more?: readonly string[]
}
type Watch = ReturnType<ReturnType<OrcaRuntimeService['pulseIntake']>['routeWatch']>

export function clickUpCardAccount(viewer: {
  id: string
  workspaceId?: string
}): string | undefined {
  return viewer.id && viewer.workspaceId
    ? createHash('sha256')
        .update(JSON.stringify(['clickup', viewer.workspaceId, viewer.id]))
        .digest('hex')
    : undefined
}

export function sameClickUpAccount(
  place: Pick<RouterPlace, 'sourceAccount'>,
  viewer: { id: string; workspaceId?: string }
): boolean {
  return !!place.sourceAccount && place.sourceAccount === clickUpCardAccount(viewer)
}

export type ConfirmedDestination = { room: string } | { repo: string }

export type HqRouterScope = {
  currentSource?: () => boolean
  key: string
  room: string
  projects: string[]
  repos: readonly string[]
  projectOfRepo: ReadonlyMap<string, string>
  placeProject: string | null
  /** A rule names HQ: a destination above the rooms, not a project of the room. */
  hqTarget?: boolean
  watchedLead: string | null
  dmHistory: boolean
  focus?: { tasks: string[]; projects: string[] }
}

export function hqResolveRouterScope(
  placing: HqSpacePlacing,
  connection: IntakeConnection,
  channel: string,
  projects: readonly string[],
  watch: Watch,
  confirmed?: ConfirmedDestination,
  ownerPick = false
): HqRouterScope | null {
  if (
    !placing.complete ||
    !connection.account ||
    !connection.tenant ||
    !channel ||
    watch === false
  ) {
    return null
  }
  const sources = placing.spaces.filter(
    (space) => space.messenger === connection.provider || space.tasks === connection.provider
  )
  const named = [...new Set(projects.map((p) => p.toLowerCase()))]
  // Why (20.12): HQ is a destination above the rooms; a room's lead watching the thread outranks it.
  const hqTarget = !watch && named.includes('hq')
  // Why (19.12): a rule naming a project no room of this source holds cannot place it, so it must
  // not veto the owner's own pick; automatic routing still stops on it.
  const claims = named.filter(
    (claim) =>
      claim !== 'hq' &&
      (!ownerPick ||
        sources.some((space) => space.projects.some((project) => project.toLowerCase() === claim)))
  )
  if (claims.length > 1) {
    return null
  }
  const placeProject = claims[0] ?? null
  const connected = sources.filter(
    (space) =>
      (!watch || space.slug === watch.room) &&
      (!placeProject || space.projects.some((project) => project.toLowerCase() === placeProject))
  )
  // Only a direct choice can disambiguate connected rooms. An existing rule always wins.
  const rooms =
    connected.length > 1 && confirmed && !watch && !placeProject
      ? connected.filter((space) =>
          'room' in confirmed
            ? space.slug === confirmed.room
            : space.repoIds.includes(confirmed.repo)
        )
      : connected
  if (rooms.length !== 1) {
    return null
  }
  const [space] = rooms
  const unique = space.projects.filter(
    (project) =>
      !placing.spaces.some(
        (other) =>
          other.slug !== space.slug &&
          other.projects.some((p) => p.toLowerCase() === project.toLowerCase())
      )
  )
  if (placeProject && !unique.some((p) => p.toLowerCase() === placeProject)) {
    return null
  }
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        'router-v5',
        connection.provider,
        connection.tenant,
        connection.account,
        channel,
        space.slug,
        placeProject,
        watch,
        unique.toSorted(),
        space.repoIds.toSorted(),
        ...(hqTarget ? ['hq-target'] : [])
      ])
    )
    .digest('hex')
  return {
    key,
    room: space.slug,
    projects: unique,
    repos: space.repoIds,
    projectOfRepo: placing.projectOfRepo,
    placeProject,
    hqTarget,
    watchedLead: watch?.lead ?? null,
    dmHistory: sources.length === 1 && !watch
  }
}

export function routerRepo(worktreeId: string | null): string | null {
  if (!worktreeId) {
    return null
  }
  const key = parseWorkspaceKey(worktreeId)
  return key?.type === 'folder'
    ? null
    : getRepoIdFromWorktreeId(key?.type === 'worktree' ? key.worktreeId : worktreeId)
}

export function scopedProject(
  scope: HqRouterScope,
  project: string | null,
  repo: string | null
): boolean {
  if (project && !scope.projects.some((p) => p.toLowerCase() === project.toLowerCase())) {
    return false
  }
  if (!repo) {
    return !!project
  }
  const mapped = scope.projectOfRepo.get(repo)
  return (
    scope.repos.includes(repo) &&
    (!mapped || !project || mapped.toLowerCase() === project.toLowerCase())
  )
}

export function scopedPage(scope: HqRouterScope, page: HqProjectPage): boolean {
  return scopedProject(scope, page.slug, page.repoId)
}

export function scopedSession(scope: HqRouterScope, session: HqSession): boolean {
  return (
    session.workspace === scope.room &&
    (!scope.watchedLead || session.sessionId === scope.watchedLead) &&
    scopedProject(scope, session.project, routerRepo(session.worktreeId))
  )
}

/** A top-level group can span several separately watched thread roots. */
export function sharedRouterScope(
  place: RouterPlace,
  resolve: (root: string) => HqRouterScope | null
): HqRouterScope | null {
  const scope = resolve(place.threadTs ?? place.ts)
  if (!scope || place.threadTs || place.channel === 'clickup') {
    return scope
  }
  return (place.more ?? []).every((ts) => resolve(ts)?.key === scope.key) ? scope : null
}
