import { selectedRoute, followRoute } from '../hq-plus/hq-router-visit'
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

it('carries the selected router version even when the manual feed excludes it', () => {
  const first = request('store')
  const second = request('billing')
  const feed = { entries: [], sessions: [], inbox: [first, second], now: 1 }
  const data = { feed, waits: [], people: [], sessions: null, stats: null }
  const rows = ogRows(data, [], [], null, true)
  expect(rows.router[1].routeTarget).toMatchObject({ id: second.id, refId: second.refId })
  expect(rows.decide).toHaveLength(0)
})

it('opens only the second exact live route and refuses changed, closed, missing or duplicate versions', () => {
  const first = request('store')
  const second = request('billing')
  const target = { ...second, room: 'finance', project: 'billing' }
  const scope = {
    room: 'finance',
    manual: true,
    spaces: [{ slug: 'finance', projects: ['billing'], repoIds: [] }],
    repos: []
  }
  const read = (...rest: PulseInboxItem[]) => selectedRoute(target, [first, ...rest], scope)
  expect(read(second)?.item.id).toBe('billing')
  expect(read({ ...second, refId: first.refId })).toBeNull()
  expect(read({ ...second, doneAt: 5 })).toBeNull()
  expect(read({ ...second, body: 'changed' })).toBeNull()
  expect(read()).toBeNull()
  expect(read(second, second)).toBeNull()
  expect(selectedRoute(target, [second], { ...scope, room: 'elsewhere' })).toBeNull()
  expect(selectedRoute(target, [second], { ...scope, spaces: [] })).toBeNull()
})

it('preserves a waiting answer only while its original reference is still eligible', () => {
  const answer = {
    ...request('store'),
    kind: 'hq-waiting-reply',
    refId: JSON.stringify({
      waitingId: 'sample',
      replyTs: '1.0',
      project: 'store',
      reply: 'Approved'
    })
  }
  const target = { ...answer, room: null, project: 'store' }
  const scope = { room: null, manual: true, spaces: [], repos: [] }
  expect(selectedRoute(target, [request('other'), answer], scope)).toMatchObject({
    reply: { reply: 'Approved' }
  })
  expect(selectedRoute(target, [answer], { ...scope, manual: false })).toBeNull()
  expect(
    selectedRoute(
      target,
      [{ ...answer, refId: answer.refId.replace('Approved', 'Changed') }],
      scope
    )
  ).toBeNull()
})

it('never restores a stale read after removal between the click and loading, or after leaving', async () => {
  const item = request('store')
  const target = { ...item, project: 'store', room: null }
  const card = selectedRoute(target, [item], { room: null, manual: true, spaces: [], repos: [] })
  expect(card).not.toBeNull()
  const seen: (string | null)[] = []
  const slow = Promise.withResolvers<typeof card>()
  let first = true
  const watcher = followRoute(
    () => {
      const read = first ? slow.promise : Promise.resolve(null)
      first = false
      return read
    },
    (value) => seen.push(value?.item.id ?? null)
  )
  const pending = watcher.refresh()
  await watcher.refresh()
  slow.resolve(card)
  await pending
  expect(seen).toEqual([null])
  const other = followRoute(
    async () => card,
    (value) => seen.push(value?.item.id ?? null)
  )
  const late = other.refresh()
  other.stop()
  await late
  expect(seen).toEqual([null])
})

it('rejects remote or ambiguous repository authority and never transfers to the route destination room', () => {
  const item = request('store')
  const route = {
    ...item,
    refId: JSON.stringify({
      channel: 'sample',
      ts: '1',
      pasted: true,
      project: 'store',
      repoId: 'store'
    })
  }
  const target = { ...route, room: 'sales', project: 'store' }
  const scope = {
    room: 'sales',
    manual: true,
    spaces: [{ slug: 'sales', projects: ['store'], repoIds: [] }],
    repos: [{ id: 'store' }]
  }
  expect(selectedRoute(target, [route], scope)?.item.id).toBe('store')
  expect(
    selectedRoute(target, [route], {
      ...scope,
      repos: [{ id: 'store', executionHostId: 'runtime:other' }]
    })
  ).toBeNull()
  expect(
    selectedRoute(target, [route], { ...scope, repos: [{ id: 'store' }, { id: 'store' }] })
  ).toBeNull()
  expect(
    selectedRoute(target, [route], {
      ...scope,
      spaces: [...scope.spaces, { slug: 'new', projects: [], repoIds: ['store'] }]
    })
  ).toBeNull()
})

it('refuses intake already assigned or in delivery before exposing any focused action', () => {
  const base = request('store')
  for (const extra of [
    { sent: { chat: 'first', title: 'First', at: 1 } },
    { taken: { chat: 'next', title: 'Next', at: 1, report: null } },
    { deliveryPending: true }
  ]) {
    const item = {
      ...base,
      refId: JSON.stringify({ channel: 'sample', ts: '1', pasted: true, text: 'Export', ...extra })
    }
    expect(
      selectedRoute({ ...item, room: null, project: 'store' }, [item], {
        room: null,
        manual: true,
        spaces: [],
        repos: []
      })
    ).toBeNull()
  }
})
