import { buildHqChatList } from '../hq/hq-chat-list'
import { expect, it } from 'vitest'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { ogRows } from './og-plus-data'

function request(project: string | null): PulseInboxItem {
  return {
    id: project ?? 'unknown',
    kind: 'hq-intake',
    title: 'Export',
    body: null,
    urgency: 'urgent',
    refKind: 'slack-message',
    refId: JSON.stringify({
      channel: 'sample',
      ts: '1.0',
      venue: 'dm',
      author: 'Ann',
      project,
      text: 'Check the export',
      pasted: true,
      route: {
        target: 'new',
        targetTitle: null,
        repoId: null,
        project,
        level: 'worker',
        how: 'model',
        why: 'Export',
        auto: false,
        alternatives: [],
        confidence: 0.7,
        model: 'sample'
      }
    }),
    actions: [],
    dedupeKey: null,
    createdAt: 1,
    readAt: null,
    doneAt: null,
    doneAction: null
  }
}

it('isolates router messages and summaries during a room change, including unknown projects', () => {
  const feed = {
    entries: [],
    sessions: [],
    inbox: [request('store'), request('billing'), request(null)],
    now: 1
  }
  const data = { feed, waits: [], people: [], sessions: null, stats: null }
  const spaces = [{ slug: 'shop', name: 'Store', repoIds: [], projects: ['store'], color: 'gray' }]
  const read = (room: string | null) => ogRows(data, [], spaces, room, true)
  expect(read(null).router.map((row) => row.title)).toHaveLength(3)
  expect(read('shop').router.map((row) => row.project)).toEqual(['store'])
  expect(read('shop').projects.map((row) => row.title)).toEqual(['store'])
  expect(read('removed').router).toEqual([])
})

it('keeps a mirrored remote session out of local chat previews and projects', () => {
  const tabs = buildHqChatList(
    {
      workspaces: [
        {
          repoId: 'store',
          repoName: 'Store',
          worktreeId: 'inventory',
          worktreeName: 'Inventory',
          executionHostId: 'local',
          hostKind: 'local',
          workspaceKind: 'worktree'
        }
      ],
      cards: []
    },
    [
      {
        id: 'chat',
        entityId: 'sample',
        worktreeId: 'inventory',
        groupId: 'main',
        label: 'Export',
        customLabel: null,
        contentType: 'agent-session',
        agentSessionAgent: 'codex',
        color: null,
        sortOrder: 0,
        createdAt: 1,
        executionHostId: 'runtime:elsewhere'
      }
    ]
  )
  const data = { feed: null, waits: [], people: [], sessions: null, stats: null }
  expect(tabs).toHaveLength(1)
  expect(ogRows(data, tabs, [], null, false).chats).toEqual([])
  expect(ogRows(data, tabs, [], null, false).projects).toEqual([])
})

it('preserves pending approvals in a different room even without a project', () => {
  const approval = { ...request(null), kind: 'outgoing-approval', refId: 'draft' }
  const feed = { entries: [], sessions: [], inbox: [approval], now: 1 }
  const data = { feed, waits: [], people: [], sessions: null, stats: null }
  const spaces = [{ slug: 'shop', name: 'Store', repoIds: [], projects: ['store'], color: 'gray' }]
  expect(ogRows(data, [], spaces, 'shop', false).decide.map((row) => row.inboxId)).toEqual([
    'unknown'
  ])
})

it('never attributes a decision with identical text to a different draft', () => {
  const draft = {
    id: 'first',
    at: 1,
    workspace: 'shop',
    kind: 'approve.request',
    project: 'store',
    address: null,
    sessionId: null,
    personId: null,
    title: 'Store update',
    body: 'Thanks!',
    needs: 'owner:approve',
    status: 'done' as const,
    replyTo: null,
    refKind: 'draft',
    refId: 'first',
    links: [],
    source: 'sample',
    dedupeKey: null
  }
  const second = { ...draft, id: 'second', refId: 'second', title: 'Billing update', at: 2 }
  const result = {
    ...draft,
    id: 'decision',
    kind: 'approve.result',
    title: 'Approved → Billing: Message',
    at: 3,
    refKind: 'decision',
    refId: 'decision'
  }
  const feed = { entries: [draft, second, result], sessions: [], inbox: [], now: 4 }
  const rows = ogRows(
    { feed, waits: [], people: [], sessions: null, stats: null },
    [],
    [],
    null,
    false
  )
  expect(rows.history.map((row) => row.title)).toEqual(['Billing update', 'Store update'])
})
