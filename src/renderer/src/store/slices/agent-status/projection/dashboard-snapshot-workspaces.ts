import type { AppState } from '@/store/types'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import {
  DASHBOARD_MAX_LABEL_LENGTH,
  type DashboardCard,
  type DashboardCardHostKind,
  type DashboardCardWorkspaceKind
} from '../../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { RepoIcon } from '../../../../../../shared/repository/appearance/repo-icon'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import { parseAppSshPtyId } from '../../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getStructuredAgentSessionTabs } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'

export type ActiveDashboardWorkspace = {
  projectId: string
  projectName: string
  repo: AppState['repos'][number] | null
  repoIcon: RepoIcon | null
  worktree: AppState['worktreesByRepo'][string][number] & { parentWorktreeId?: string | null }
  workspaceKind: DashboardCardWorkspaceKind
  remoteHostKind: Extract<DashboardCardHostKind, 'ssh' | 'remote'> | null
  hostLabel?: string
}

/** Metadata-free reads use only repos/worktreesByRepo/folderWorkspaces/projectGroups; widen the bucket-count memo key whenever this ungated set grows. */
export type DashboardWorkspaceState = Pick<AppState, 'repos' | 'worktreesByRepo'> &
  Partial<
    Pick<
      AppState,
      'folderWorkspaces' | 'projectGroups' | 'runtimeEnvironments' | 'settings' | 'sshTargetLabels'
    >
  >

type OpenChatWorkspaceState = DashboardWorkspaceState &
  Partial<
    Pick<
      AppState,
      | 'detectedWorktreesByRepo'
      | 'sshConnectionStates'
      | 'unifiedTabsByWorktree'
      | 'worktreeCatalogAuthorityByRepoHost'
    >
  >

function buildHostLabelLookup(
  state: DashboardWorkspaceState
): ReadonlyMap<ExecutionHostId, string> {
  const labels = new Map<ExecutionHostId, string>()
  for (const [targetId, label] of state.sshTargetLabels ?? []) {
    labels.set(toSshExecutionHostId(targetId), label)
  }
  for (const environment of state.runtimeEnvironments ?? []) {
    labels.set(toRuntimeExecutionHostId(environment.id), environment.name)
  }
  for (const [hostId, label] of getHostDisplayLabelOverrides(state.settings)) {
    labels.set(hostId, label)
  }
  return labels
}

function remoteHostKind(
  connectionId: string | null | undefined,
  executionHostId: string | null | undefined
): ActiveDashboardWorkspace['remoteHostKind'] {
  if (connectionId || executionHostId?.startsWith('ssh:')) {
    return 'ssh'
  }
  return executionHostId && executionHostId !== 'local' ? 'remote' : null
}

export function collectActiveDashboardOwnerIds(state: DashboardWorkspaceState): Set<string> {
  const ownerIds = new Set<string>()
  const worktreesByRepo = selectWorktreesByRepo(state)
  if (worktreesByRepo) {
    for (const repo of state.repos ?? []) {
      const worktrees = worktreesByRepo[repo.id]
      if (!worktrees) {
        continue
      }
      for (const worktree of worktrees) {
        if (!worktree.isArchived) {
          ownerIds.add(worktree.id)
        }
      }
    }
  }
  for (const folderWorkspace of selectFolderWorkspaces(state) ?? []) {
    if (!folderWorkspace.isArchived) {
      ownerIds.add(folderWorkspaceKey(folderWorkspace.id))
    }
  }
  return ownerIds
}

export function collectActiveDashboardWorkspaces(
  state: DashboardWorkspaceState,
  includeMapMetadata = true
): ActiveDashboardWorkspace[] {
  const workspaces: ActiveDashboardWorkspace[] = []
  const seenWorkspaceIds = new Set<string>()
  let hostLabels: ReadonlyMap<ExecutionHostId, string> | null = null
  const resolveHostLabel = (executionHostId: ExecutionHostId): string | undefined => {
    const parsed = includeMapMetadata ? parseExecutionHostId(executionHostId) : null
    if (parsed?.kind !== 'ssh' && parsed?.kind !== 'runtime') {
      return undefined
    }
    hostLabels ??= buildHostLabelLookup(state)
    const label =
      hostLabels.get(executionHostId) ??
      (parsed.kind === 'ssh' ? parsed.targetId : parsed.environmentId)
    return sliceAtCodeUnitLimit(label, DASHBOARD_MAX_LABEL_LENGTH)
  }

  for (const repo of state.repos ?? []) {
    for (const worktree of selectWorktreesByRepo(state)?.[repo.id] ?? []) {
      if (worktree.isArchived) {
        continue
      }
      seenWorkspaceIds.add(worktree.id)
      const workspaceHostLabel = includeMapMetadata
        ? resolveHostLabel(getWorktreeExecutionHostId(worktree, repo))
        : undefined
      workspaces.push({
        projectId: repo.id,
        projectName: repo.displayName,
        repo,
        repoIcon: repo.repoIcon ?? null,
        worktree,
        workspaceKind: includeMapMetadata && isFolderRepo(repo) ? 'folder' : 'worktree',
        remoteHostKind: includeMapMetadata
          ? remoteHostKind(repo.connectionId, worktree.hostId ?? repo.executionHostId)
          : null,
        ...(workspaceHostLabel ? { hostLabel: workspaceHostLabel } : {})
      })
    }
  }

  const projectGroupsById = new Map(
    (state.projectGroups ?? []).map((projectGroup) => [projectGroup.id, projectGroup])
  )
  for (const folderWorkspace of state.folderWorkspaces ?? []) {
    const worktree = folderWorkspaceToWorktree(folderWorkspace)
    if (folderWorkspace.isArchived || seenWorkspaceIds.has(worktree.id)) {
      continue
    }
    const projectGroup = projectGroupsById.get(folderWorkspace.projectGroupId)
    const workspaceHostLabel = includeMapMetadata
      ? resolveHostLabel(getWorktreeExecutionHostId(worktree, undefined))
      : undefined
    workspaces.push({
      projectId: `folder-workspace:${folderWorkspace.projectGroupId}`,
      projectName: projectGroup?.name ?? folderWorkspace.name,
      repo: null,
      repoIcon: null,
      worktree,
      workspaceKind: 'folder',
      remoteHostKind: includeMapMetadata
        ? remoteHostKind(
            folderWorkspace.connectionId ?? projectGroup?.connectionId,
            worktree.hostId ?? projectGroup?.executionHostId
          )
        : null,
      ...(workspaceHostLabel ? { hostLabel: workspaceHostLabel } : {})
    })
  }
  return workspaces
}

function lastPathPart(path: string): string {
  return path.split(/[\\/]/).findLast(Boolean) ?? path
}

function unlistedWorktree(tab: Tab, repoId: string, path: string): Worktree {
  return {
    id: tab.worktreeId,
    repoId,
    ...(tab.executionHostId ? { hostId: tab.executionHostId } : {}),
    displayName: lastPathPart(path),
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path,
    head: '',
    branch: '',
    isBare: false,
    isMainWorktree: false
  }
}

/** Only a catalog read on the tab's own host proves deletion; a repo on two hosts with no host on the tab proves nothing. */
function openChatFolderIsDeleted(state: OpenChatWorkspaceState, tab: Tab, repoId: string): boolean {
  const owners = state.repos?.filter(({ id }) => id === repoId) ?? []
  const hostId =
    tab.executionHostId ?? (owners.length === 1 ? getRepoExecutionHostId(owners[0]) : null)
  const { worktreeCatalogAuthorityByRepoHost, detectedWorktreesByRepo, sshConnectionStates } = state
  if (!hostId || !worktreeCatalogAuthorityByRepoHost || !detectedWorktreesByRepo) {
    return false
  }
  return worktreeCatalogConfirmsAbsence(
    {
      repos: state.repos,
      worktreesByRepo: state.worktreesByRepo,
      detectedWorktreesByRepo,
      worktreeCatalogAuthorityByRepoHost,
      sshConnectionStates: sshConnectionStates ?? new Map(),
      runtimeEnvironments: state.runtimeEnvironments ?? []
    },
    tab.worktreeId,
    hostId
  )
}

/**
 * Custom build (hq-open-chat-listed, T30): the workspaces of open chats that `listed` lacks — a checkout
 * hidden as external, an archived one, one not read yet. A folder Git no longer reports is deleted: its
 * leftover tab cannot run and stays out (owner 24.12). The floating workspace shows its own.
 */
function collectOpenChatWorkspaces(
  state: OpenChatWorkspaceState,
  listed: readonly ActiveDashboardWorkspace[]
): ActiveDashboardWorkspace[] {
  const seen = new Set(listed.map(({ worktree }) => worktree.id))
  const workspaces: ActiveDashboardWorkspace[] = []
  for (const tab of getStructuredAgentSessionTabs(state.unifiedTabsByWorktree ?? {})) {
    if (seen.has(tab.worktreeId) || isFloatingWorkspaceId(tab.worktreeId)) {
      continue
    }
    seen.add(tab.worktreeId)
    const parsed = splitWorktreeIdForFilesystem(tab.worktreeId)
    const folder = state.folderWorkspaces?.find(
      ({ id }) => folderWorkspaceKey(id) === tab.worktreeId
    )
    const repoId = parsed?.repoId ?? tab.worktreeId
    const detected = selectDetectedWorktreesByRepo(state)?.[repoId]
    const known = folder
      ? folderWorkspaceToWorktree(folder)
      : [...(selectWorktreesByRepo(state)?.[repoId] ?? []), ...(detected?.worktrees ?? [])].find(
          ({ id }) => id === tab.worktreeId
        )
    if (!known && openChatFolderIsDeleted(state, tab, repoId)) {
      continue
    }
    const repo = state.repos?.find(({ id }) => id === repoId) ?? null
    const worktree = known ?? unlistedWorktree(tab, repoId, parsed?.worktreePath ?? tab.worktreeId)
    const group = state.projectGroups?.find(({ id }) => id === folder?.projectGroupId)
    workspaces.push({
      projectId: worktree.repoId,
      projectName: repo?.displayName ?? group?.name ?? worktree.displayName,
      repo,
      repoIcon: repo?.repoIcon ?? null,
      worktree,
      workspaceKind: folder || (repo && isFolderRepo(repo)) ? 'folder' : 'worktree',
      remoteHostKind: remoteHostKind(
        repo?.connectionId ?? folder?.connectionId,
        worktree.hostId ?? repo?.executionHostId
      )
    })
  }
  return workspaces
}

export function collectDashboardWorkspaces(
  state: OpenChatWorkspaceState,
  includeMapMetadata: boolean,
  includeOpenChats = false
): ActiveDashboardWorkspace[] {
  const listed = collectActiveDashboardWorkspaces(state, includeMapMetadata)
  return includeOpenChats ? [...listed, ...collectOpenChatWorkspaces(state, listed)] : listed
}

export function dashboardCardHostKind(
  workspace: ActiveDashboardWorkspace,
  ptyId: string | null,
  terminalInput: DashboardCard['terminalInput'],
  clientPlatform: NodeJS.Platform
): DashboardCardHostKind {
  if (workspace.remoteHostKind) {
    return workspace.remoteHostKind
  }
  if (ptyId && parseAppSshPtyId(ptyId)) {
    return 'ssh'
  }
  if (ptyId && getRemoteRuntimePtyEnvironmentId(ptyId)) {
    return 'remote'
  }
  return clientPlatform === 'win32' && terminalInput?.hostPlatform === 'linux' ? 'wsl' : 'local'
}

export function dashboardCardMapWorkspaceMetadata(
  workspace: ActiveDashboardWorkspace,
  ptyId: string | null,
  terminalInput: DashboardCard['terminalInput'],
  clientPlatform: NodeJS.Platform
): {
  hostKind: DashboardCardHostKind
  executionHostId: ExecutionHostId
  workspaceKind: DashboardCardWorkspaceKind
  hostLabel?: string
} {
  return {
    hostKind: dashboardCardHostKind(workspace, ptyId, terminalInput, clientPlatform),
    executionHostId: getWorktreeExecutionHostId(workspace.worktree, workspace.repo ?? undefined),
    workspaceKind: workspace.workspaceKind,
    ...(workspace.hostLabel ? { hostLabel: workspace.hostLabel } : {})
  }
}
