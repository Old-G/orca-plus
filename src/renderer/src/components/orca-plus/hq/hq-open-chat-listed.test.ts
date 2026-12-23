import { expect, it } from 'vitest'
import {
  buildDashboardSnapshot,
  type DashboardSnapshotInput
} from '../../dashboard/snapshot/build-dashboard-snapshot'
import { getStructuredAgentSessionTabs } from '../../native-chat/session/status/structured-agent-session-tabs'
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
  unifiedTabsByWorktree: Object.fromEntries(tabs.map((tab) => [tab.worktreeId, [tab]])),
  tabsByWorktree: {},
  terminalLayoutsByTabId: {},
  runtimePaneTitlesByTabId: {},
  agentStatusByPaneKey: { projection: { list: () => [], changeCursor: () => 0 }, get: () => {} }
} as unknown as DashboardSnapshotInput

const listOf = (includeOpenChats: boolean) =>
  buildHqChatList(
    buildDashboardSnapshot(state, 0, { includeOpenChats, includeFilterOptions: false }),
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

it('the board outside HQ keeps to the workspaces Orca lists', () => {
  expect(listOf(false).map((item) => item.worktreeId)).toEqual([LISTED])
})
