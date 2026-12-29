import {
  isNativeLocalLocation,
  isRepoOnCatalogHost
} from '../../shared/execution-host/execution-host'
import { hqMrMentions, hqMrProjectOfRepo } from '../../shared/hq-mr-watch'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { getRemoteUrl } from '../git/remotes/repo-remote-queries'
import {
  parseGitLabProjectRef,
  parseGitLabProjectRefCandidate
} from '../gitlab/projects/project-ref-parser'
import { resolveSshConfigHostname } from '../github/repositories/github-ssh-host-alias-resolution'
import { normalizeGitLabRemoteHost } from '../../shared/git/remotes/git-remote-host-alias'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { readHqRouterScope } from './hq-router-source'
import { hqPlacementRevision, readHqSpacePlacing } from './hq-spaces'
import { routerRepo, scopedSession, type HqRouterScope } from './hq-router-scope'
import { hqRouterAdmission } from './hq-router-guard'
import { incomingHash } from './hq-incoming-hold'
import type { IncomingInput } from './hq-incoming-input'
import type { IncomingTarget } from '../../shared/hq-incoming-review'
import { routerWorkSession } from './hq-router-chats'

export type IncomingHost = { store: Store; runtime: OrcaRuntimeService }
export type IncomingRoute = {
  target: IncomingTarget
  session: string | null
  worktree: string
  repo: string
  stamp: string
}
export function nativeStamp(id: string, worktree: string, background = false) {
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(id)
  if (
    !host ||
    !record?.lease.runtimeFence ||
    (!host.tabs.isSessionTabVisible(id) &&
      !(background && host.deps.store.isSessionInBackground(id))) ||
    !isNativeLocalLocation(record.location)
  ) {
    return null
  }
  const { workspaceKind, workspaceId } = record.location
  const key =
    workspaceKind === 'folder' && !workspaceId.startsWith('folder:')
      ? `folder:${workspaceId}`
      : workspaceId
  if (key !== worktree) {
    return null
  }
  return incomingHash(
    id,
    record.location,
    record.lease.runtimeFence,
    record.permissionMode,
    record.provider,
    record.accountHome,
    record.launchedAccount,
    record.options
  )
}
// Why (Codex 20.12 P1): an account-specific ssh alias origin names the forge only through ssh config.
async function originProjectRef(repoPath: string) {
  const url = (await getRemoteUrl(repoPath)) ?? ''
  const direct = parseGitLabProjectRef(url)
  if (direct) {
    return direct
  }
  const alias = /^(?:ssh|git\+ssh):\/\/|^(?![a-z][a-z0-9+.-]*:\/\/)/i.test(url.trim())
    ? parseGitLabProjectRefCandidate(url)
    : null
  if (!alias) {
    return null
  }
  const { hostname } = await resolveSshConfigHostname(alias.host, { repoPath })
  return hostname ? { host: normalizeGitLabRemoteHost(hostname), path: alias.path } : null
}
export function localRepo(store: Store, id: string) {
  const repo = store.getRepo(id)
  return repo && isRepoOnCatalogHost(repo) ? repo : null
}
export async function incomingScope(
  host: IncomingHost,
  input: IncomingInput
): Promise<HqRouterScope | null> {
  const { runtime, store } = host
  const path = store.getSettings().hqPath
  if (!path || !input.link || !input.origin.sourceAccount) {
    return null
  }
  if (input.source !== 'gitlab') {
    if (!input.place) {
      return null
    }
    const scope = await readHqRouterScope(
      runtime,
      path,
      input.place,
      input.address ? { room: input.address.room } : undefined,
      true,
      true
    )
    if (
      !scope ||
      path !== store.getSettings().hqPath ||
      (input.address && scope.room !== input.address.room) ||
      (input.place.sourceScope && input.place.sourceScope !== scope.key) ||
      (input.place.route?.scope && input.place.route.scope !== scope.key)
    ) {
      return null
    }
    return scope
  }
  const ref = hqMrMentions(input.link).refs[0]
  if (!ref || !input.origin.sourceProjectId) {
    return null
  }
  const revision = hqPlacementRevision(path)
  const placing = await readHqSpacePlacing(path)
  if (!placing.complete) {
    return null
  }
  const candidate = routerRepo(input.waiting?.worktreeId ?? null)
  const repos = [...placing.projectOfRepo].filter(([id, project]) =>
    candidate ? id === candidate : hqMrProjectOfRepo(ref.projectPath, [project]) === project
  )
  if (repos.length !== 1) {
    return null
  }
  const [repoId, project] = repos[0]
  const repo = localRepo(store, repoId)
  if (!repo) {
    return null
  }
  const origin = await originProjectRef(repo.path)
  if (origin?.host !== ref.host || origin.path !== ref.projectPath) {
    return null
  }
  const rooms = placing.spaces.filter(
    (s) => s.repoIds.includes(repoId) && s.projects.includes(project)
  )
  if (rooms.length !== 1 || (input.address && input.address.room !== rooms[0].slug)) {
    return null
  }
  const room = rooms[0].slug
  const currentSource = () =>
    store.getSettings().hqPath === path &&
    hqPlacementRevision(path) === revision &&
    localRepo(store, repoId)?.path === repo.path
  return currentSource()
    ? {
        key: incomingHash(input.origin.sourceAccount, origin, ref.iid, repo.id, room, revision),
        room,
        projects: [project],
        repos: [repo.id],
        projectOfRepo: new Map([[repo.id, project]]),
        placeProject: project,
        watchedLead: null,
        dmHistory: false,
        currentSource
      }
    : null
}

export function routeStamp(
  host: IncomingHost,
  scope: HqRouterScope,
  sessionId: string,
  expected?: string
) {
  const { runtime, store } = host
  const session = runtime.pulseGetSession(sessionId)
  if (
    !session?.worktreeId ||
    !scopedSession(scope, session) ||
    hqSessionClosed(session) ||
    runtime.pulseRouter().serviceChat(sessionId) ||
    runtime.pulseRouter().liveChat(sessionId) !== sessionId
  ) {
    return null
  }
  if (sessionId !== expected && !routerWorkSession(runtime, scope, session)) {
    return null
  }
  const repoId = routerRepo(session.worktreeId)
  if (!repoId || !localRepo(store, repoId)) {
    return null
  }
  const native = nativeStamp(sessionId, session.worktreeId)
  return native
    ? {
        session,
        repoId,
        stamp: incomingHash(
          native,
          session.address,
          session.project,
          session.taskRef,
          session.worktreeId,
          session.workspace,
          session.openedAt
        )
      }
    : null
}
export function newWorkspace(host: IncomingHost, scope: HqRouterScope, repoId: string) {
  const repo = localRepo(host.store, repoId)
  const project = scope.projectOfRepo.get(repoId)
  if (
    !repo ||
    !project ||
    !scope.repos.includes(repoId) ||
    scope.watchedLead ||
    scope.hqTarget ||
    (scope.placeProject && scope.placeProject.toLowerCase() !== project.toLowerCase())
  ) {
    return null
  }
  const worktree = getRepoMainWorktreeId(repo)
  return { project, worktree, stamp: incomingHash(repo.id, repo.path, worktree, scope.key) }
}

export async function checkedAddress(
  host: IncomingHost,
  input: IncomingInput,
  scope: HqRouterScope,
  route: IncomingRoute
) {
  const { runtime, store } = host
  const path = store.getSettings().hqPath
  const exact = !!route.session && route.session === input.address?.sessionId
  if (!exact && input.address?.sameSessionOnly) {
    return null
  }
  const admission =
    input.source === 'gitlab' || exact
      ? null
      : input.place &&
        (await hqRouterAdmission(
          runtime,
          () => store.getSettings().hqPath,
          input.place,
          route.session ? 'manual' : 'manual-start',
          route.session ?? undefined,
          route.session ? undefined : route.repo,
          true
        ))
  if (!exact && input.source !== 'gitlab' && (!admission || admission.scope !== scope.key)) {
    return null
  }
  const valid = () => {
    if (
      !path ||
      store.getSettings().hqPath !== path ||
      !scope.currentSource?.() ||
      (admission && !admission.current())
    ) {
      return false
    }
    return route.session
      ? routeStamp(host, scope, route.session, input.address?.sessionId)?.stamp === route.stamp
      : newWorkspace(host, scope, route.repo)?.stamp === route.stamp
  }
  return valid() ? valid : null
}
