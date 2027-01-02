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

function chat(session: string, remote = false) {
  return buildHqChatList(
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
        id: session,
        entityId: session,
        worktreeId: 'inventory',
        groupId: 'main',
        label: 'Export',
        customLabel: null,
        contentType: 'agent-session',
        agentSessionAgent: 'codex',
        color: null,
        sortOrder: 0,
        createdAt: 1,
        executionHostId: remote ? 'runtime:elsewhere' : 'local'
      }
    ]
  )
}

it('keeps a mirrored remote session out of local chat previews and projects', () => {
  const tabs = chat('sample', true)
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

const linked = {
  feed: null,
  waits: [],
  people: [],
  sessions: null,
  stats: null,
  chatLinks: {
    links: [{ sessionId: 'helper', parentSessionId: 'lead', via: 'launch' as const, at: 1 }],
    continues: []
  }
}

it('keeps the helper reachable by its own tab when the parent disappears between reads', () => {
  const helper = chat('helper')
  const rows = ogRows(linked, [...chat('lead'), ...helper], [], null, false)
  expect(rows.chats.map((row) => row.chat?.tab.id)).toEqual(['lead'])
  expect(rows.chats[0].helpers?.map((row) => row.chat?.tab.id)).toEqual(['helper'])
  expect(rows.projects[0].related?.map((row) => row.chat?.tab.id)).toEqual(['lead'])
  const after = ogRows(linked, helper, [], null, false)
  expect(after.chats.map((row) => row.chat?.tab.id)).toEqual(['helper'])
})

it('keeps reports scoped to the selected room and session and discards an obsolete next step', () => {
  const report = {
    id: 'r',
    at: 1,
    workspace: 'shop',
    kind: 'chat.report',
    project: 'store',
    address: null,
    sessionId: 'lead',
    personId: null,
    title: 'Report',
    body: 'Next: Verify stock',
    needs: 'nobody',
    status: 'done' as const,
    replyTo: null,
    refKind: null,
    refId: null,
    links: [],
    source: 'chat-report',
    dedupeKey: null
  }
  const entries = [
    report,
    { ...report, id: 'other', workspace: 'other', at: 2, body: 'Next: Private' },
    { ...report, id: 'another', sessionId: 'another', at: 3, body: 'Next: Unrelated' }
  ]
  const read = () =>
    ogRows(
      { ...linked, feed: { entries, sessions: [], inbox: [], now: 5 } },
      chat('lead'),
      [{ slug: 'shop', name: 'Shop', repoIds: ['store'], projects: ['store'], color: 'gray' }],
      'shop',
      false
    ).chats[0]
  expect(read().next).toBe('Verify stock')
  entries.push({ ...report, id: 'latest', at: 4, body: 'Done: Verified' })
  expect(read().next).toBeFalsy()
})
