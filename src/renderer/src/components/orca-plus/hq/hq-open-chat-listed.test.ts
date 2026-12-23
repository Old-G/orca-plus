import { expect, it } from 'vitest'
import {
  buildDashboardSnapshot,
  type DashboardSnapshotInput
} from '../../dashboard/snapshot/build-dashboard-snapshot'
import { createDashboardSnapshotReuse } from '../../dashboard/snapshot/dashboard-snapshot-reuse'
import { getStructuredAgentSessionTabs } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { buildHqChatList, hqChatOfKey } from './hq-chat-list'

const chatTab = (sessionId: string, worktreeId: string): Tab => ({
  id: `structured-agent-session-${sessionId}`,
  entityId: sessionId,
  groupId: 'group-1',
  worktreeId,
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  label: 'Claude',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

const worktree = (path: string, displayName: string, over: Partial<Worktree> = {}) => ({
  id: `repo-1::${path}`,
  repoId: 'repo-1',
  path,
  displayName,
  branch: '',
  head: '',
  isArchived: false,
  ...over
})

const LISTED = 'repo-1::/work/acme'
const HIDDEN = 'repo-1::/elsewhere/acme-fix'
const ARCHIVED = 'repo-1::/work/acme-old'
const DELETED = 'repo-1::/work/acme-gone'
const UNKNOWN = 'repo-9::/work/beta'
const UNREAD = 'repo-2::/work/gamma-fix'

const tabs = [
  chatTab('listed', LISTED),
  chatTab('hidden', HIDDEN),
  chatTab('archived', ARCHIVED),
  chatTab('deleted', DELETED),
  chatTab('unknown', UNKNOWN),
  chatTab('unread', UNREAD),
  chatTab('floating', FLOATING_TERMINAL_WORKTREE_ID)
]

const state = {
  repos: [{ id: 'repo-1', path: '/work/acme', displayName: 'acme', badgeColor: '', addedAt: 0 }],
  worktreesByRepo: {
    'repo-1': [
      worktree('/work/acme', 'main'),
      worktree('/work/acme-old', 'old', { isArchived: true })
    ]
  },
  detectedWorktreesByRepo: {
    'repo-1': { authoritative: true, worktrees: [worktree('/elsewhere/acme-fix', 'fix/limit')] },
    'repo-2': { authoritative: false, worktrees: [] }
  },
  worktreeCatalogAuthorityByRepoHost: { 'repo-1\0local': { executionHostId: 'local' } },
  runtimeEnvironments: [],
  unifiedTabsByWorktree: Object.fromEntries(tabs.map((tab) => [tab.worktreeId, [tab]])),
  tabsByWorktree: {},
  terminalLayoutsByTabId: {},
  runtimePaneTitlesByTabId: {},
  agentStatusByPaneKey: { projection: { list: () => [], changeCursor: () => 0 }, get: () => {} }
} as unknown as DashboardSnapshotInput

const listOf = (includeOpenChats: boolean, over: Partial<DashboardSnapshotInput> = {}) =>
  buildHqChatList(
    buildDashboardSnapshot({ ...state, ...over }, 0, {
      includeOpenChats,
      includeFilterOptions: false
    }),
    getStructuredAgentSessionTabs(state.unifiedTabsByWorktree!)
  )

it('an open chat whose folder is unknown is still listed', () => {
  const rows = listOf(true).map((item) => [
    hqChatOfKey(item.key)?.sessionId,
    item.repoId,
    item.projectName,
    item.worktreeName
  ])
  expect(rows).toEqual([
    ['listed', 'repo-1', 'acme', 'main'],
    ['hidden', 'repo-1', 'acme', 'fix/limit'],
    ['archived', 'repo-1', 'acme', 'old'],
    ['unknown', 'repo-9', 'beta', 'beta'],
    ['unread', 'repo-2', 'gamma-fix', 'gamma-fix']
  ])
})

it('a chat whose folder was deleted is not listed', () => {
  expect(listOf(true).map((item) => item.worktreeId)).not.toContain(DELETED)
})

it('a project reopened as a folder keeps the chats of its worktrees', () => {
  const repos = state.repos.map((repo) => ({ ...repo, kind: 'folder' as const }))
  expect(listOf(true, { repos }).map((item) => item.worktreeId)).toContain(DELETED)
})

it('a repo on two hosts hides only a chat whose own host lacks the folder', () => {
  const repos = [
    ...state.repos,
    { ...state.repos[0], connectionId: 'box', executionHostId: 'ssh:box' as const }
  ]
  const chatOn = (executionHostId?: Tab['executionHostId']) => ({
    ...state.unifiedTabsByWorktree,
    [DELETED]: [{ ...chatTab('deleted', DELETED), executionHostId }]
  })
  const listed = (executionHostId?: Tab['executionHostId']) =>
    listOf(true, { repos, unifiedTabsByWorktree: chatOn(executionHostId) }).map(
      (item) => item.worktreeId
    )
  expect(listed('ssh:box')).toContain(DELETED)
  expect(listed()).toContain(DELETED)
  expect(listed('local')).not.toContain(DELETED)
})

it('a deleted folder on one host does not hide the live chat of the other host', () => {
  const repos = [
    ...state.repos,
    { ...state.repos[0], connectionId: 'box', executionHostId: 'ssh:box' as const }
  ]
  const both = [
    { ...chatTab('deleted', DELETED), executionHostId: 'local' as const },
    { ...chatTab('on-box', DELETED), executionHostId: 'ssh:box' as const }
  ]
  const unifiedTabsByWorktree = { ...state.unifiedTabsByWorktree, [DELETED]: both }
  expect(listOf(true, { repos, unifiedTabsByWorktree }).map((item) => item.worktreeId)).toContain(
    DELETED
  )
})

it('a chat of a deleted folder leaves once the project is read', () => {
  const reuse = createDashboardSnapshotReuse()
  const listed = (over: Partial<DashboardSnapshotInput>) =>
    buildHqChatList(
      buildDashboardSnapshot({ ...state, ...over }, 0, {
        includeOpenChats: true,
        includeFilterOptions: false,
        reuse
      }),
      getStructuredAgentSessionTabs(state.unifiedTabsByWorktree!)
    ).map((item) => item.worktreeId)
  expect(listed({ worktreeCatalogAuthorityByRepoHost: {} })).toContain(DELETED)
  expect(listed({})).not.toContain(DELETED)
})

it('the board outside HQ keeps to the workspaces Orca lists', () => {
  expect(listOf(false).map((item) => item.worktreeId)).toEqual([LISTED])
})
