import { describe, expect, it } from 'vitest'
import type { HqSession } from '../../shared/hq-journal'
import type { HqLiveSession } from '../../shared/hq-sessions'
import {
  hqAddressOpenChats,
  hqChatSessionOf,
  hqChatInventory,
  hqChatTabs,
  hqLiveSessions,
  hqTabClosedNotes
} from './hq-session-live'
import { resolveHqPinTarget } from './hq-chat-pin'
import { hqSessionClosed } from '../../shared/hq-sessions'

import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'

const NOW = new Date(2026, 9, 24, 15, 0).getTime()

function known(sessionId: string, over: Partial<HqSession> = {}): HqSession {
  return {
    sessionId,
    address: `acme-api/${sessionId}`,
    agent: 'claude',
    worktreeId: 'r-api::/w/api',
    workspace: 'acme',
    project: 'acme-api',
    state: 'done',
    contextPct: null,
    openedAt: NOW - 5 * 3_600_000,
    lastActivityAt: NOW - 3_600_000,
    closedAt: null,
    parentSessionId: null,
    taskRef: null,
    ...over
  }
}

describe('HQ+ session dispatcher: what each chat is doing now', () => {
  it('reads chat ids from tab ids and pane keys only', () => {
    expect(hqChatSessionOf('structured-agent-session-claude_ab12:tab-1')).toBe('claude_ab12')
    expect(hqChatSessionOf('structured-agent-session-claude_ab12')).toBe('claude_ab12')
    expect(hqChatSessionOf('terminal-7')).toBeNull()
  })

  it('keeps the conversation in a reopened slot and ignores the stale id on a reused tab', () => {
    const store = {
      getWorkspaceSession: () => ({
        unifiedTabs: {
          'repo::/app': [
            { contentType: 'agent-session', id: 'agent-chat-tab-v1-1', entityId: 'real' },
            { contentType: 'agent-session', id: 'structured-agent-session-stale', entityId: 'new' },
            { contentType: 'terminal', id: 'structured-agent-session-shell', entityId: 'shell' }
          ]
        }
      })
    } as unknown as Parameters<typeof hqChatTabs>[0]
    expect(hqChatTabs(store).map((t) => t.sessionId)).toEqual(['real', 'new'])
  })

  it('tabs outside the recent journal window retain their closure and last activity', () => {
    const live = hqLiveSessions({
      sessions: [],
      stored: (id) => known(id, { state: id === 'gone' ? 'closed' : 'done' }),
      agents: [],
      tabs: ['gone', 'old'].map((sessionId) => ({
        sessionId,
        worktreeId: 'w',
        lastFocusedAt: null,
        focused: false
      })),
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      placeOfWorktree: () => ({ project: null, workspace: 'none' }),
      windowFocused: false,
      now: NOW
    })
    expect(live.find((s) => s.sessionId === 'gone')?.state).toBe('closed')
    expect(live.find((s) => s.sessionId === 'old')).toMatchObject({
      state: 'done',
      lastActivityAt: NOW - 3_600_000
    })
  })

  it('a chat already marked closed does not keep its tab open', () => {
    const ids = [
      'gone',
      // A restart made its tab anew, after the close.
      'restarted',
      'looked-at',
      'pinned',
      'visible',
      'waiting',
      'active',
      'unknown',
      'remote',
      'reopened'
    ]
    const ps = {
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      truncated: false,
      worktrees: [
        {
          worktreeId: 'r-api::/w/main',
          repoId: 'r-api',
          hostId: 'local',
          isMainWorktree: true,
          agents: []
        }
      ]
    } as unknown as NonNullable<Parameters<typeof hqChatInventory>[0]>
    const record = (id: string) => {
      if (id === 'unknown') {
        return null
      }
      const row = agentSessionRecordFixture(
        agentSessionLeaseFixture({ claimStatus: 'released', sessionId: id })
      )
      row.location.workspaceId = 'r-api::/w/api'
      row.lastTurn = { state: 'settled', at: NOW - 1000 }
      if (id === 'remote') {
        row.location.executionHostId = 'ssh:remote'
      }
      if (id === 'reopened') {
        row.reopenedAt = NOW
      }
      return row
    }
    expect(
      hqChatInventory({ ...ps, truncated: true }, record).retired(
        'gone',
        'r-api::/w/api',
        NOW - 1000
      )
    ).toBe(false)
    const live = hqLiveSessions({
      sessions: ids.map((id) => known(id, { state: 'closed', closedAt: NOW - 1000 })),
      agents: [{ sessionId: 'active', state: 'working', updatedAt: NOW }],
      tabs: ids.map((sessionId) => ({
        sessionId,
        worktreeId: 'r-api::/w/api',
        focused: false,
        pinned: sessionId === 'pinned',
        createdAt: sessionId === 'restarted' ? NOW : NOW - 2000,
        lastFocusedAt: sessionId === 'looked-at' ? NOW : null
      })),
      retired: hqChatInventory(ps, record).retired,
      asking: new Set(['waiting']),
      shownChats: new Set(['visible']),
      contextPct: new Map(),
      name: () => null,
      placeOfWorktree: () => ({ project: null, workspace: 'acme' }),
      windowFocused: false,
      now: NOW
    })
    expect(live.filter((s) => !s.tabOpen).map((s) => s.sessionId)).toEqual(['gone', 'restarted'])
    expect(live.find((s) => s.sessionId === 'gone')?.state).toBe('closed')
  })

  it('a chat the owner pinned in the db reads as pinned with no pinned tab, and a handoff chain ends at the live chat', () => {
    const live = hqLiveSessions({
      sessions: [known('kept'), known('other')],
      agents: [],
      tabs: [],
      pinned: (sessionId) => sessionId === 'kept',
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      placeOfWorktree: () => ({ project: null, workspace: 'none' }),
      windowFocused: false,
      now: NOW
    })
    expect(live.filter((s) => s.pinned).map((s) => s.sessionId)).toEqual(['kept'])
    expect(
      resolveHqPinTarget(
        [
          { ...live[0], sessionId: 'old-chat-1', address: 'a/b', handedOffTo: 'new-chat-2' },
          { ...live[0], sessionId: 'new-chat-2', address: 'a/b' }
        ],
        'a/b'
      ).sessionId
    ).toBe('new-chat-2')
  })

  it('takes the state from the live agent, the open question and the tab, in that order', () => {
    const read = (windowFocused: boolean) =>
      hqLiveSessions({
        sessions: [known('busy'), known('asks'), known('gone'), known('idle')],
        agents: [{ sessionId: 'busy', state: 'working', updatedAt: NOW - 1_000 }],
        tabs: [
          { sessionId: 'busy', worktreeId: 'r-api::/w/api', lastFocusedAt: null, focused: false },
          {
            sessionId: 'asks',
            worktreeId: 'r-api::/w/api',
            lastFocusedAt: NOW - 600_000,
            focused: false
          },
          { sessionId: 'idle', worktreeId: 'r-api::/w/api', lastFocusedAt: null, focused: true },
          {
            sessionId: 'idle',
            worktreeId: 'r-api::/w/api',
            lastFocusedAt: NOW - 1000,
            focused: false
          },
          { sessionId: 'fresh', worktreeId: 'r-kite::/w/kite', lastFocusedAt: null, focused: false }
        ],
        asking: new Set(['asks']),
        contextPct: new Map([['idle', 41]]),
        name: () => null,
        placeOfWorktree: () => ({ project: 'kite', workspace: 'hobby' }),
        windowFocused,
        now: NOW
      })
    const live = read(true)
    const by = new Map(live.map((session) => [session.sessionId, session]))
    expect(by.get('busy')).toMatchObject({
      state: 'working',
      midTurn: true,
      lastActivityAt: NOW - 1_000
    })
    expect(by.get('asks')).toMatchObject({
      state: 'waiting',
      midTurn: false,
      ownerAt: NOW - 600_000
    })
    expect(by.get('gone')).toMatchObject({ state: 'closed', tabOpen: false, ownerAt: null })
    expect(by.get('idle')).toMatchObject({
      state: 'done',
      ownerAt: NOW,
      contextPct: 41,
      onScreen: true
    })
    expect(by.get('asks')?.onScreen).toBe(false)
    // A shown tab in a window behind another app is not in front of the owner.
    expect(read(false).find((session) => session.sessionId === 'idle')?.onScreen).toBe(false)
    expect(by.get('fresh')).toMatchObject({ project: 'kite', workspace: 'hobby', address: null })
  })

  it('a chat a window reports shown stays shown with the window behind another app (05.12)', () => {
    const live = hqLiveSessions({
      sessions: [known('pane'), known('split'), known('side'), known('back'), known('closed')],
      agents: [],
      tabs: [
        { sessionId: 'pane', worktreeId: 'w', lastFocusedAt: null, focused: true },
        { sessionId: 'split', worktreeId: 'w', lastFocusedAt: null, focused: false },
        { sessionId: 'side', worktreeId: 'w', lastFocusedAt: null, focused: false },
        { sessionId: 'back', worktreeId: 'w', lastFocusedAt: null, focused: false }
      ],
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      placeOfWorktree: () => ({ project: null, workspace: 'acme' }),
      windowFocused: false,
      shownChats: new Set(['pane', 'split', 'side', 'closed']),
      now: NOW
    })
    const by = new Map(live.map((session) => [session.sessionId, session]))
    expect(by.get('pane')).toMatchObject({ onScreen: false, shown: true })
    expect(by.get('split')?.shown).toBe(true)
    expect(by.get('side')?.shown).toBe(true)
    expect(by.get('back')?.shown).toBeUndefined()
    // A report for a chat with no open tab does not make it look open.
    expect(by.get('closed')?.shown).toBeUndefined()
  })
})

function open(sessionId: string, over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId,
    address: null,
    project: 'kite',
    workspace: 'hobby',
    worktreeId: 'r-kite::/w/kite',
    name: 'Палитра: перенос',
    state: 'working',
    midTurn: true,
    lastActivityAt: NOW - 60_000,
    contextPct: null,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: null,
    ...over
  }
}

describe('HQ+ session dispatcher: a chat gets its address at first sight', () => {
  it('names an open chat in its first turn, keeps a stored address, leaves the rest alone', () => {
    const stored = new Map([
      ['old', known('old', { address: 'kite/earlier', lastActivityAt: NOW - 9_000 })],
      ['quiet', known('quiet', { address: null, state: 'waiting', lastActivityAt: NOW - 7_000 })]
    ])
    const { live, notes } = hqAddressOpenChats(
      [
        open('claude_ab12cd34first'),
        open('old'),
        open('quiet', { name: 'Refunds' }),
        open('nameless', { name: null }),
        open('shut', { tabOpen: false }),
        open('named', { address: 'kite/named' })
      ],
      (sessionId) => stored.get(sessionId) ?? null,
      NOW
    )
    expect(live.map((chat) => chat.address)).toEqual([
      'kite/palitra-perenos',
      'kite/earlier',
      'kite/refunds',
      null,
      null,
      'kite/named'
    ])
    expect(notes).toMatchObject([
      {
        sessionId: 'claude_ab12cd34first',
        address: 'kite/palitra-perenos',
        workspace: 'hobby',
        project: 'kite',
        state: 'working',
        at: NOW - 60_000
      },
      // Why: only the address is filled; the stored state and activity stay as they were.
      { sessionId: 'quiet', address: 'kite/refunds', state: 'waiting', at: NOW - 7_000 }
    ])
  })
})

describe('HQ+ session dispatcher: every chat has its own address (hq-chat-roles)', () => {
  const lead = 'От лида (Lead · Лид, модели и лимиты, chat/lead-x). Задача: T4'

  it('gives two chats launched with the same prompt start different addresses', () => {
    const { live, notes } = hqAddressOpenChats(
      [open('first', { name: lead }), open('second', { name: lead })],
      () => null,
      NOW
    )
    const [first, second] = live.map((chat) => chat.address)
    expect(first).toMatch(/^kite\/ot-lida-lead-/)
    expect(second).toBe(`${first}-2`)
    expect(notes.map((note) => note.address)).toEqual([first, second])
  })

  it('does not take an address another chat already holds, closed ones included', () => {
    const { live } = hqAddressOpenChats(
      [open('new', { name: 'Refunds' })],
      () => null,
      NOW,
      (address, sessionId) =>
        sessionId !== 'old' && (address === 'kite/refunds' || address === 'kite/refunds-2')
    )
    expect(live[0].address).toBe('kite/refunds-3')
  })

  it('names a role chat by its role and task, without the label or the rest of the brief', () => {
    const { live } = hqAddressOpenChats(
      [
        open('w', { name: 'W · T4 адрес и роль чата в Orca+. От лида (Lead', role: 'worker' }),
        open('lead', { name: 'LEAD · Модели и лимиты', role: 'lead' }),
        open('sub', { name: 'Хуки лида', role: 'sublead' }),
        open('rev', { name: 'REVIEW · T4 diff. Критерии', role: 'review' })
      ],
      () => null,
      NOW
    )
    expect(live.map((chat) => chat.address)).toEqual([
      'kite/w-t4-adres-i-rol-chata-v-orca',
      'kite/lead-modeli-i-limity',
      'kite/sublead-huki-lida',
      'kite/review-t4-diff'
    ])
  })

  it('hands each chat its role from the record, null when it was launched without one', () => {
    const live = hqLiveSessions({
      sessions: [known('a'), known('b')],
      agents: [],
      tabs: [],
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      role: (sessionId) => (sessionId === 'a' ? 'worker' : null),
      placeOfWorktree: () => ({ project: null, workspace: 'acme' }),
      windowFocused: true,
      now: NOW
    })
    const by = new Map(live.map((session) => [session.sessionId, session.role]))
    expect(by.get('a')).toBe('worker')
    expect(by.get('b')).toBeNull()
  })
})

describe('HQ+ session dispatcher: a parked chat (hq-handoff-parked)', () => {
  it('names the chat that continues a handed-off one, and nothing for the others', () => {
    const live = hqLiveSessions({
      sessions: [known('old'), known('new')],
      agents: [],
      tabs: [],
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      successor: (sessionId) => (sessionId === 'old' ? 'new' : null),
      placeOfWorktree: () => ({ project: null, workspace: '_unassigned' }),
      windowFocused: false,
      now: NOW
    })
    expect(live.find((chat) => chat.sessionId === 'old')?.handedOffTo).toBe('new')
    expect(live.find((chat) => chat.sessionId === 'new')).not.toHaveProperty('handedOffTo')
  })
})

describe('HX T1: one «closed» mark for a chat whose tab is gone', () => {
  const tab = (sessionId: string) => ({
    sessionId,
    worktreeId: 'r-api::/w/api',
    lastFocusedAt: null,
    focused: false
  })
  const sessions = [
    known('gone'),
    known('open'),
    known('busy'),
    known('shown'),
    known('running'),
    known('already', { state: 'closed', closedAt: NOW - 7_200_000 })
  ]
  const live = (tabs: ReturnType<typeof tab>[]) =>
    hqLiveSessions({
      sessions,
      agents: [{ sessionId: 'busy', state: 'working', updatedAt: NOW - 1_000 }],
      tabs,
      shownChats: new Set(['shown']),
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      placeOfWorktree: () => ({ project: 'acme-api', workspace: 'acme' }),
      windowFocused: true,
      now: NOW
    })

  it('marks closed only a quiet native chat with no tab and no running agent, at its last activity', () => {
    const notes = hqTabClosedNotes({
      sessions,
      live: live([tab('open')]),
      tabsRead: true,
      shown: new Set(['shown']),
      idle: (sessionId) => sessionId !== 'running'
    })
    expect(notes.map((note) => note.sessionId)).toEqual(['gone'])
    // Why +1: a replayed sighting of the same finished turn is older and leaves the close (Codex r1).
    expect(notes[0]).toMatchObject({ state: 'closed', at: NOW - 3_600_000 + 1 })
  })

  it('waits while the journal has not caught up with the chat’s last turn (Codex r2)', () => {
    const behind = live([tab('open')]).map((chat) =>
      chat.sessionId === 'gone' ? { ...chat, lastActivityAt: chat.lastActivityAt + 60_000 } : chat
    )
    const notes = hqTabClosedNotes({
      sessions,
      live: behind,
      tabsRead: true,
      shown: new Set(['shown']),
      idle: (sessionId) => sessionId !== 'running'
    })
    expect(notes).toEqual([])
  })

  it('counts an open chat as mid-turn when no state could be read, one with no tab as closed', () => {
    const read = hqLiveSessions({
      sessions: [known('open'), known('gone')],
      tabs: [tab('open')],
      ...hqChatInventory(null, () => null),
      asking: new Set(),
      contextPct: new Map(),
      name: () => null,
      placeOfWorktree: () => ({ project: 'acme-api', workspace: 'acme' }),
      windowFocused: true,
      now: NOW
    })
    expect(read.map((chat) => [chat.sessionId, chat.midTurn])).toEqual([
      ['open', true],
      ['gone', false]
    ])
  })

  it('writes nothing before the tabs were read', () => {
    expect(
      hqTabClosedNotes({
        sessions,
        live: live([]),
        tabsRead: false,
        shown: new Set(),
        idle: () => true
      })
    ).toEqual([])
  })

  it('reads a row closed by state or by closedAt alike', () => {
    expect(hqSessionClosed({ state: 'closed', closedAt: null })).toBe(true)
    expect(hqSessionClosed({ state: 'done', closedAt: 5 })).toBe(true)
    expect(hqSessionClosed({ state: 'done', closedAt: null })).toBe(false)
  })
})
