import { describe, expect, it } from 'vitest'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusBoardProjects } from './hq-plus-board-projects'
import { hqPlusBoardChats, hqPlusBoardSessions } from './hq-plus-board-chats'

const chat = (
  sessionId: string,
  group: HqChatItem['group'],
  at: number,
  project = 'acme'
): HqChatItem => {
  const tab: Tab = {
    id: structuredAgentSessionTabId(sessionId),
    entityId: sessionId,
    groupId: 'group-1',
    worktreeId: `wt-${project}`,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: sessionId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: at
  }
  return {
    kind: 'chat',
    tab,
    key: sessionId,
    group,
    displayState: 'idle',
    agentType: 'claude',
    card: null,
    repoId: `repo-${project}`,
    worktreeId: `wt-${project}`,
    projectName: project,
    worktreeName: 'main',
    hostKind: 'local',
    sortAt: at,
    placedAt: at
  }
}

const links = (
  spawned: [child: string, parent: string, at?: number, via?: 'launch' | 'send'][],
  continues: [next: string, from: string][] = []
): HqChatLinksResult => ({
  links: spawned.map(([sessionId, parentSessionId, at = 1, via = 'launch']) => ({
    sessionId,
    parentSessionId,
    via,
    at
  })),
  continues: continues.map(([sessionId, fromSessionId]) => ({ sessionId, fromSessionId }))
})

const keys = (items: readonly HqChatItem[]) => items.map((item) => item.key).sort()
// HQ has no room; Acme's repos are in room acme; the owner's own repo in personal.
const roomOfRepo = new Map([
  ['repo-acme-tasks', 'acme'],
  ['repo-acme-pm', 'acme'],
  ['repo-own', 'personal']
])

describe('hqPlusBoardChats (lead board in any room)', () => {
  const lead = chat('lead', 'done', 1, 'hq')
  const w1 = chat('w1', 'done', 2, 'acme-tasks')
  const w1b = chat('w1b', 'done', 3, 'acme-pm')
  const other = chat('other', 'done', 4, 'acme-pm')
  const mine = chat('mine', 'done', 5, 'own')
  const items = [lead, w1, w1b, other, mine]
  const chain = links([['w1', 'lead']], [['w1b', 'w1']])

  it('lead in HQ with no room, worker in Acme, Personal open: the board shows the workers', () => {
    expect(keys(hqPlusBoardChats({ items, room: 'personal', roomOfRepo, links: chain }))).toEqual([
      'lead',
      'mine',
      'w1',
      'w1b'
    ])
  })

  it('keeps cross-room workers but stops at independent project leads and their teams', () => {
    const independent = (item: HqChatItem) => item === lead || item === other
    const board = hqPlusBoardChats({
      items,
      room: 'personal',
      roomOfRepo,
      links: links([
        ['w1', 'lead'],
        ['other', 'lead'],
        ['w1b', 'other']
      ]),
      isLead: independent,
      isProjectLead: independent
    })
    expect(keys(board)).toEqual(['lead', 'mine', 'w1'])
  })

  it('a chat of another room under no chat of this room stays out; no links — the room only', () => {
    expect(keys(hqPlusBoardChats({ items, room: 'personal', roomOfRepo, links: null }))).toEqual([
      'lead',
      'mine'
    ])
  })

  it('all rooms and the workers own room are unchanged', () => {
    expect(keys(hqPlusBoardChats({ items, room: null, roomOfRepo, links: chain }))).toHaveLength(5)
    expect(keys(hqPlusBoardChats({ items, room: 'acme', roomOfRepo, links: chain }))).toEqual([
      'lead',
      'other',
      'w1',
      'w1b'
    ])
  })

  it('after the Lead hands off and its old chat closes, its workers stay on the board', () => {
    const lead2 = chat('lead2', 'done', 6, 'hq')
    const handoff = links([['w1', 'lead']], [['lead2', 'lead']])
    expect(
      keys(
        hqPlusBoardChats({ items: [lead2, w1, mine], room: 'personal', roomOfRepo, links: handoff })
      )
    ).toEqual(['lead2', 'mine', 'w1'])
  })

  it('a worker whose parent link sits on its continuation stays on the board', () => {
    const relinked = links([['w1b', 'lead']], [['w1b', 'w1']])
    expect(
      keys(
        hqPlusBoardChats({
          items: [lead, w1b, mine],
          room: 'personal',
          roomOfRepo,
          links: relinked
        })
      )
    ).toEqual(['lead', 'mine', 'w1b'])
  })

  it('a Lead handed off to a chat of another room, its first chat still open: workers stay', () => {
    const lead2 = chat('lead2', 'done', 6, 'acme-pm')
    const handoff = links([['w1', 'lead']], [['lead2', 'lead']])
    expect(
      keys(
        hqPlusBoardChats({
          items: [lead, lead2, w1, mine],
          room: 'personal',
          roomOfRepo,
          links: handoff
        })
      )
    ).toEqual(['lead', 'lead2', 'mine', 'w1'])
  })

  it('that Lead keeps its continuation on the board after its last worker closes', () => {
    const lead2 = chat('lead2', 'done', 6, 'acme-pm')
    const handoff = links([['w1', 'lead']], [['lead2', 'lead']])
    expect(
      keys(
        hqPlusBoardChats({
          items: [lead, lead2, mine],
          room: 'personal',
          roomOfRepo,
          links: handoff
        })
      )
    ).toEqual(['lead', 'lead2', 'mine'])
  })
})

describe('hqPlusBoardSessions (closed chats on the lead board)', () => {
  const sessions = [
    { sessionId: 'own', workspace: 'personal' },
    { sessionId: 'w1', workspace: 'acme' },
    { sessionId: 'w2', workspace: 'acme' },
    { sessionId: 'stray', workspace: 'acme' }
  ]
  const chain = links([
    ['w1', 'lead'],
    ['w2', 'w1']
  ])

  it('keeps the room and closed chats under a chat on the board, through closed ones', () => {
    const ids = hqPlusBoardSessions({
      sessions,
      room: 'personal',
      boardSessionIds: new Set(['lead']),
      links: chain
    }).map((session) => session.sessionId)
    expect(ids).toEqual(['own', 'w1', 'w2'])
  })

  it('does not surface closed workers through another project lead in a different room', () => {
    const board = hqPlusBoardSessions({
      sessions,
      room: 'personal',
      boardSessionIds: new Set(['lead']),
      links: chain,
      isProjectLead: (session) => session.sessionId === 'w1'
    })
    expect(board.map((session) => session.sessionId)).toEqual(['own'])
  })

  it('a closed worker linked to the old Lead stays when only its continuation is on the board', () => {
    const ids = hqPlusBoardSessions({
      sessions,
      room: 'personal',
      boardSessionIds: new Set(['lead2']),
      links: links([['w1', 'lead']], [['lead2', 'lead']])
    }).map((session) => session.sessionId)
    expect(ids).toEqual(['own', 'w1'])
  })

  it('a closed worker stays when the link sits on its continuation', () => {
    const ids = hqPlusBoardSessions({
      sessions,
      room: 'personal',
      boardSessionIds: new Set(['lead']),
      links: links([['w2', 'lead']], [['w2', 'w1']])
    }).map((session) => session.sessionId)
    expect(ids).toEqual(['own', 'w1', 'w2'])
  })

  it('a closed continuation of a Lead on the board stays, from another room (Codex r2)', () => {
    const ids = hqPlusBoardSessions({
      sessions: [...sessions, { sessionId: 'lead2', workspace: 'acme' }],
      room: 'personal',
      boardSessionIds: new Set(['lead']),
      links: links([['w1', 'lead2']], [['lead2', 'lead']])
    }).map((session) => session.sessionId)
    expect(ids).toEqual(['own', 'w1', 'lead2'])
  })

  it('all rooms keep every session', () => {
    expect(
      hqPlusBoardSessions({ sessions, room: null, boardSessionIds: new Set(), links: chain })
    ).toHaveLength(4)
  })
})

it('uses a unique lead heading only within the visible room and never changes the launch target', () => {
  const head = chat('active', 'working', 2, 'home')
  const run = {
    key: 'lead:active',
    lead: head,
    leadSession: null,
    hub: head,
    rows: [{ item: head, depth: 0, children: 0, earlier: false, startedBy: null }],
    counts: { chats: 1, projects: 1, working: 1, needsYou: 0 }
  }
  const placement = (room: string | null, title: string, plan?: string) => {
    const projects = hqPlusBoardProjects({
      repos: ['home', 'shop', 'store'].map((slug) => ({ id: `repo-${slug}`, displayName: slug })),
      hqRepoId: 'repo-home',
      slugs: new Map([
        ['repo-shop', 'shop'],
        ['repo-store', 'store']
      ]),
      labels: { shop: 'Atlas', store: 'Inventory' },
      aliases: { shop: ['Атлас'], store: ['Склад'] },
      plans: plan ? new Map([['active', { title, project: plan }]]) : new Map(),
      sessions: new Map([['active', { project: 'home', name: title }]]),
      room,
      roomOfRepo: new Map([
        ['repo-shop', 'work'],
        ['repo-store', 'work']
      ]),
      runs: [run]
    })
    return projects.filter((p) => p.runs.length).map((p) => p.repoId)
  }
  expect(placement('work', 'Лид Атлас, проверка')).toEqual(['repo-shop'])
  expect(placement('other', 'Лид Атлас, проверка')).toEqual(['repo-home'])
  expect(placement(null, 'Discuss Atlas')).toEqual(['repo-home'])
  expect(placement(null, 'Atlas', 'store')).toEqual(['repo-store'])
  expect(run.hub.repoId).toBe('repo-home')
})

it('folds a part repo into its parent block only when the parent is on the board', () => {
  const part = chat('p1', 'working', 2, 'worker')
  const run = {
    key: 'chat:p1',
    lead: part,
    leadSession: null,
    hub: part,
    rows: [{ item: part, depth: 0, children: 0, earlier: false, startedBy: null }],
    counts: { chats: 1, projects: 1, working: 1, needsYou: 0 }
  }
  const blocks = (ids: string[]) =>
    hqPlusBoardProjects({
      repos: ids.map((slug) => ({ id: `repo-${slug}`, displayName: slug })),
      slugs: new Map(ids.map((slug) => [`repo-${slug}`, slug])),
      parts: { worker: 'core', batch: 'core' },
      plans: new Map(),
      sessions: new Map(),
      room: null,
      roomOfRepo: new Map(),
      runs: [run]
    }).map((p) => [p.slug, p.runs.length])
  expect(blocks(['core', 'worker', 'batch'])).toEqual([['core', 1]])
  expect(blocks(['worker', 'batch'])).toEqual([
    ['worker', 1],
    ['batch', 0]
  ])
})

it('the project’s own open lead goes first in its block; the other chats keep their order', () => {
  const roles = {
    sub: 'sublead',
    plain: null,
    own: 'lead',
    partLead: 'lead',
    last: 'worker'
  } as const
  const repoOf = (id: string): string => (id === 'partLead' ? 'worker' : 'core')
  const runs = Object.keys(roles).map((id) => {
    const item = chat(id, 'working', 2, repoOf(id))
    return {
      key: `lead:${id}`,
      lead: item,
      leadSession: null,
      hub: item,
      rows: [{ item, depth: 0, children: 0, earlier: false, startedBy: null }],
      counts: { chats: 1, projects: 1, working: 1, needsYou: 0 }
    }
  })
  const order = (sessions: Record<string, 'lead' | 'sublead' | 'worker' | null>) =>
    hqPlusBoardProjects({
      repos: ['core', 'worker'].map((slug) => ({ id: `repo-${slug}`, displayName: slug })),
      slugs: new Map(['core', 'worker'].map((slug) => [`repo-${slug}`, slug])),
      parts: { worker: 'core' },
      plans: new Map(),
      sessions: new Map(
        Object.entries(sessions).map(([id, role]) => [id, { project: repoOf(id), role }])
      ),
      room: null,
      roomOfRepo: new Map(),
      runs
    })[0]?.runs.map((run) => run.key.slice('lead:'.length))
  expect(order(roles)).toEqual(['own', 'sub', 'plain', 'partLead', 'last'])
  expect(order({ ...roles, own: 'worker' })).toEqual(['sub', 'plain', 'own', 'partLead', 'last'])
})
