import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HqChatRole } from '../../../shared/hq-chat-role'
import { PulseDb } from './pulse-db'

const open: PulseDb[] = []
function db(): PulseDb {
  const made = new PulseDb(':memory:')
  open.push(made)
  return made
}
afterEach(() => {
  for (const made of open.splice(0)) {
    made.close()
  }
})

const link = (sessionId: string, parentSessionId: string, at = 1) =>
  ({ sessionId, parentSessionId, via: 'launch', at }) as const

/** The row a build before TR1 wrote for every first message between two chats. */
const storedMessageLink = (d: PulseDb, sessionId: string, parentSessionId: string, at = 1): void =>
  void d['core'].db
    .prepare(
      "INSERT INTO chat_links (session_id, parent_session_id, via, at) VALUES (?, ?, 'send', ?)"
    )
    .run(sessionId, parentSessionId, at)

describe('chat pins', () => {
  it('a pin is its own flag: set, kept once, taken back, never a role', () => {
    const d = db()
    d.chats.pin('c1', 1)
    d.chats.pin('c1', 2)
    expect(d.chats.isPinned('c1')).toBe(true)
    expect(d.chats.isPinned('c2')).toBe(false)
    expect(d.chats.roleOf('c1')).toBeNull()
    d.chats.unpin('c1')
    expect(d.chats.isPinned('c1')).toBe(false)
  })
})

describe('light-start marks (hq-intake-light)', () => {
  it('outlive a restart, and a cleared one does not come back', () => {
    const folder = mkdtempSync(join(tmpdir(), 'pulse-intake-'))
    try {
      const path = join(folder, 'pulse.db')
      const before = new PulseDb(path)
      before.chats.markIntake('c1', 1)
      before.chats.markIntake('c2', 1)
      before.chats.clearIntake('c2')
      before.close()
      const after = new PulseDb(path)
      open.push(after)
      expect(['c1', 'c2', 'c3'].map((id) => after.chats.isIntake(id))).toEqual([true, false, false])
      expect(after.chats.roleOf('c1')).toBeNull()
      after.close()
      open.pop()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('chat links', () => {
  it('a launch makes the immediate parent responsible without rewriting its own role or accepting a relay', () => {
    const d = db()
    const base = {
      agent: 'claude',
      worktreeId: 'tree',
      workspace: 'room',
      project: 'acme',
      state: 'working' as const,
      contextPct: null,
      taskRef: null,
      parentSessionId: null,
      at: 1
    }
    const ids = ['dispatcher', 'worker', 'nested', 'peer']
    d.noteSessions(ids.map((sessionId) => ({ ...base, sessionId, address: `acme/${sessionId}` })))
    d.chats.setRole({ sessionId: 'worker', role: 'worker', at: 1 })
    d.chats.link(link('worker', 'dispatcher'))
    d.chats.link(link('nested', 'worker'))
    d.chats.link({ ...link('peer', 'nested'), via: 'send' })
    expect(d.router.leadOf('worker')).toBe('dispatcher')
    expect(d.router.leadOf('nested')).toBe('worker')
    expect(d.chats.reportParent('peer')).toBeNull()
    expect([...d.chats.coordinators(ids)].sort()).toEqual([
      ['dispatcher', 'lead'],
      ['worker', 'sublead']
    ])
    expect(d.chats.roleOf('worker')).toBe('worker')
    expect(d.router.liveChat('dispatcher')).toBe('dispatcher')
    d.chats.setRole({ sessionId: 'dispatcher', role: 'lead', at: 2 })
    d.noteSessions([{ ...base, sessionId: 'replacement', address: 'acme/replacement' }])
    d.chats.link(link('replacement', 'dispatcher', 2))
    d.chats.setRole({ sessionId: 'replacement', role: 'lead', at: 2 })
    expect(d.router.leadOf('worker')).toBe('dispatcher')
    d.chats.moveLead({
      chat: 'acme/worker',
      sessionId: 'worker',
      fromLead: 'dispatcher',
      toLead: 'nested',
      toSessionId: 'nested',
      at: 3
    })
    expect(d.chats.reportParent('worker')).toBeNull()
    expect(d.chats.reportParent('nested')).toBeNull()
    d.chats.moveLead({
      chat: 'acme/nested',
      sessionId: 'nested',
      fromLead: 'worker',
      toLead: 'none',
      toSessionId: '',
      at: 3
    })
    expect(d.chats.reportParent('nested')).toBeNull()
    expect(d.router.leadOf('nested')).toBeNull()
  })

  it('follows a confirmed handoff on either end, refusing a fork or a different private room', () => {
    const d = db()
    const note = (sessionId: string, parentSessionId: string | null, workspace = 'room') =>
      d.noteSessions([
        {
          sessionId,
          parentSessionId,
          address: `acme/${sessionId}`,
          agent: 'claude',
          worktreeId: 'tree',
          workspace,
          project: 'acme',
          state: 'working',
          contextPct: null,
          taskRef: null,
          at: 1
        }
      ])
    note('p', null, '_all')
    note('w', null)
    note('w2', 'w')
    note('p2', 'p', '_all')
    d.chats.link(link('w', 'p'))
    expect(d.chats.reportParent('w2')).toMatchObject({ sessionId: 'p2' })
    expect(d.chats.reportParent('w')).toBeNull()
    note('p3', 'p', '_all')
    expect(d.chats.reportParent('w2')).toBeNull()
    note('private', null, 'other')
    note('w3', null)
    d.chats.link(link('w3', 'private'))
    expect(d.chats.reportParent('w3')).toBeNull()
  })

  describe('a chain of chats on one task', () => {
    type Chat = [id: string, address: string, role: HqChatRole | null, launchedBy?: string]
    const team = (...chats: Chat[]): PulseDb => {
      const d = db()
      for (const [index, [sessionId, address, role, launchedBy]] of chats.entries()) {
        const at = (index + 1) * 10
        d.noteSessions([
          {
            sessionId,
            address,
            parentSessionId: null,
            agent: 'claude',
            worktreeId: 'tree',
            workspace: 'room',
            project: 'acme',
            state: 'working',
            contextPct: null,
            taskRef: null,
            at
          }
        ])
        if (role) {
          d.chats.setRole({ sessionId, role, at })
        }
        if (launchedBy) {
          d.chats.link(link(sessionId, launchedBy, at))
        }
      }
      return d
    }
    const lead: Chat = ['lead', 'acme/lead-app', 'lead']
    const one: Chat = ['one', 'acme/w-t3', 'worker', 'lead']
    const two: Chat = ['two', 'acme/w-t3-2', 'worker', 'one']
    const three: Chat = ['three', 'acme/w-t3-3', 'worker', 'two']

    it('a next chat reports to the supervisor of the chain, since the later assignment', () => {
      const d = team(lead, one, two, three)
      expect(d.chats.reportParent('two')).toEqual({ sessionId: 'lead', at: 30 })
      expect(d.chats.reportParent('three')).toEqual({ sessionId: 'lead', at: 40 })
      expect([...d.chats.coordinators(['lead', 'one', 'two', 'three'])]).toEqual([['lead', 'lead']])
      d.noteSessions([{ ...d.getSession('lead')!, sessionId: 'lead2', at: 50 }])
      d.chats.moveLead({
        chat: 'acme/w-t3',
        sessionId: 'one',
        fromLead: 'lead',
        toLead: 'lead2',
        toSessionId: 'lead2',
        at: 60
      })
      expect(d.chats.reportParent('three')).toEqual({ sessionId: 'lead2', at: 60 })
    })

    it('a chain step with both a launch link and a handoff still has its supervisor', () => {
      const d = team(lead, one, two)
      d.noteSessions([{ ...d.getSession('two')!, parentSessionId: 'one', at: 40 }])
      expect(d.chats.reportParent('two')).toMatchObject({ sessionId: 'lead' })
    })

    it('a chain nobody supervises has no supervisor, least of all an earlier chat of its task', () => {
      const d = team(
        ['one', 'acme/w-t3', 'worker'],
        ['two', 'acme/w-t3-2', 'worker', 'one'],
        ['three', 'acme/w-t3-3', 'worker', 'two']
      )
      expect(['two', 'three'].map((id) => d.chats.reportParent(id))).toEqual([null, null])
    })

    it('a new Lead tells the old one nothing, though it got no role', () => {
      const d = team(
        lead,
        ['next', 'acme/lead-app-2', null, 'lead'],
        ['later', 'acme/lead-app-3', null, 'next']
      )
      expect(['next', 'later'].map((id) => d.chats.reportParent(id))).toEqual([null, null])
    })

    it('a next chat on the very same thread reports to the supervisor of the chain', () => {
      const d = team(lead, one, ['again', 'acme/w-t3', 'worker', 'one'])
      expect(d.chats.reportParent('again')?.sessionId).toBe('lead')
    })

    it('a next chat keeps its supervisor when chat 1 was continued by a handoff too', () => {
      const d = team(lead, one, two)
      d.noteSessions([
        { ...d.getSession('one')!, sessionId: 'fork', parentSessionId: 'one', at: 40 }
      ])
      expect(d.chats.reportParent('two')?.sessionId).toBe('lead')
    })

    it('a sub-Lead continued by a sub-Lead reports above it', () => {
      const d = team(
        lead,
        ['sub', 'acme/sublead-t3', 'sublead', 'lead'],
        ['sub2', 'acme/sublead-t3-2', 'sublead', 'sub']
      )
      expect(d.chats.reportParent('sub2')?.sessionId).toBe('lead')
    })

    it.each<[string, Chat[], string]>([
      ['a helper on another thread', [lead, one, ['kid', 'acme/w-check', null, 'one']], 'one'],
      [
        'the next task by number',
        [
          lead,
          ['t100', 'acme/w-dev-100', 'worker', 'lead'],
          ['kid', 'acme/w-dev-101', 'worker', 't100']
        ],
        't100'
      ],
      [
        "a sub-Lead's worker, whatever its thread",
        [lead, ['sub', 'acme/t3', 'sublead', 'lead'], ['kid', 'acme/t3-2', 'worker', 'sub']],
        'sub'
      ]
    ])('still reports to the chat that launched it: %s', (_name, chats, parent) => {
      expect(team(...chats).chats.reportParent('kid')?.sessionId).toBe(parent)
    })
  })

  it('keeps the first parent of a chat and lists the links newest first', () => {
    const d = db()
    expect(d.chats.link(link('kid', 'brain', 1))).toBe(true)
    expect(d.chats.link(link('kid', 'other', 2))).toBe(false)
    expect(d.chats.link(link('strata', 'brain', 3))).toBe(true)
    expect(d.chats.list().links.map((row) => [row.sessionId, row.parentSessionId])).toEqual([
      ['strata', 'brain'],
      ['kid', 'brain']
    ])
  })

  it('writes no link to itself or one that closes a loop', () => {
    const d = db()
    expect(d.chats.link(link('a', 'a'))).toBe(false)
    d.chats.link(link('b', 'a'))
    d.chats.link(link('c', 'b'))
    expect(d.chats.link(link('a', 'c'))).toBe(false)
  })

  it('a handoff is a continuation, not a child, and no link joins the two halves', () => {
    const d = db()
    const base = {
      address: 'acme/x',
      agent: 'claude',
      worktreeId: null,
      workspace: 'w',
      project: 'acme',
      state: 'working' as const,
      contextPct: null,
      taskRef: null,
      at: 1
    }
    d.noteSessions([
      { ...base, sessionId: 'old', parentSessionId: null },
      { ...base, sessionId: 'new', parentSessionId: 'old' }
    ])
    expect(d.chats.link(link('old', 'new'))).toBe(false)
    expect(d.chats.link(link('new', 'old'))).toBe(false)
    expect(d.chats.list()).toEqual({
      links: [],
      continues: [{ sessionId: 'new', fromSessionId: 'old' }]
    })
  })

  it('a message makes no parent, written now, stored by an older build or read from the journal (TR1)', () => {
    const d = db()
    const base = {
      agent: 'claude',
      worktreeId: null,
      workspace: 'w',
      project: 'acme',
      state: 'working' as const,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: 1
    }
    d.noteSessions([
      { ...base, sessionId: 'brain', address: 'acme/brain' },
      { ...base, sessionId: 'kid', address: 'acme/kid' }
    ])
    d.recordJournal([
      {
        workspace: 'w',
        kind: 'chat.message',
        at: 5,
        project: 'acme',
        address: 'acme/kid',
        sessionId: 'kid',
        personId: null,
        title: 'From acme/brain: take this',
        body: null,
        needs: 'agent:acme/kid',
        status: 'done',
        replyTo: null,
        refKind: 'session',
        refId: 'kid',
        source: 'chat-send',
        dedupeKey: null
      }
    ])
    storedMessageLink(d, 'peer', 'brain')
    d.chats.link({ ...link('told', 'brain'), via: 'send' })
    for (const storedOnly of [false, true]) {
      expect(d.chats.list(undefined, undefined, storedOnly).links).toEqual([])
    }
    d.chatEvents.opened('told', false, 9)
    expect(['peer', 'told'].map((id) => d.chats.isAgentOpened(id))).toEqual([false, false])
  })

  it('a message first does not take the place of the launch, nor block one the other way (TR1)', () => {
    const d = db()
    d.chats.link({ ...link('kid', 'stranger', 1), via: 'send' })
    d.chats.link({ ...link('lead', 'kid', 2), via: 'send' })
    expect(d.chats.link(link('kid', 'lead', 3))).toBe(true)
    storedMessageLink(d, 'lead2', 'kid2')
    expect(d.chats.link(link('kid2', 'lead2', 4))).toBe(true)
    expect(d.chats.list().links.map((row) => [row.sessionId, row.parentSessionId])).toEqual([
      ['kid2', 'lead2'],
      ['kid', 'lead']
    ])
  })

  it('launchLinks: the launch links of list(), in order, across Lead moves and without the journal scan (P2)', () => {
    const d = db()
    const base = {
      agent: 'claude',
      worktreeId: null,
      workspace: 'w',
      project: 'acme',
      state: 'working' as const,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: 1
    }
    d.noteSessions([
      { ...base, sessionId: 'brain', address: 'acme/brain' },
      { ...base, sessionId: 'kid', address: 'acme/kid' },
      { ...base, sessionId: 'moved', address: 'acme/moved' },
      { ...base, sessionId: 'lead2', address: 'acme/lead2' },
      { ...base, sessionId: 'sendmoved', address: 'acme/sendmoved' }
    ])
    d.chats.link(link('a', 'brain', 2))
    storedMessageLink(d, 'sendmoved', 'brain', 2)
    storedMessageLink(d, 'b', 'brain', 3)
    d.chats.link(link('moved', 'brain', 4))
    d.chats.moveLead({
      chat: 'acme/moved',
      sessionId: 'moved',
      fromLead: 'acme/brain',
      toLead: 'acme/lead2',
      toSessionId: 'lead2',
      at: 9
    })
    // A moved chat whose only link was send must not turn into a launch link.
    d.chats.moveLead({
      chat: 'acme/sendmoved',
      sessionId: 'sendmoved',
      fromLead: 'acme/brain',
      toLead: 'acme/lead2',
      toSessionId: 'lead2',
      at: 10
    })
    d.recordJournal([
      {
        workspace: 'w',
        kind: 'chat.message',
        at: 5,
        project: 'acme',
        address: 'acme/kid',
        sessionId: 'kid',
        personId: null,
        title: 'From acme/brain: take this',
        body: null,
        needs: 'agent:acme/kid',
        status: 'done',
        replyTo: null,
        refKind: 'session',
        refId: 'kid',
        source: 'chat-send',
        dedupeKey: null
      }
    ])
    const fromList = d.chats.list().links.filter((row) => row.via === 'launch')
    expect(fromList.map((row) => [row.sessionId, row.parentSessionId])).toEqual([
      ['a', 'brain'],
      ['moved', 'lead2']
    ])
    expect(d.chats.launchLinks()).toEqual(fromList)
    // A move names the Lead of a chat nobody launched too; a message alone names none (TR1).
    const { links: stored, moved } = d.chats.list(undefined, undefined, true)
    expect(moved?.sort()).toEqual(['acme/moved', 'acme/sendmoved', 'moved', 'sendmoved'])
    expect(stored.map((row) => [row.sessionId, row.parentSessionId]).sort()).toEqual([
      ['a', 'brain'],
      ['moved', 'lead2'],
      ['sendmoved', 'lead2']
    ])
    expect(stored).toEqual(d.chats.list().links)
  })

  it('launchLinks: a chat that continues a launched chat is launched by the same chat, a link of its own wins (C5)', () => {
    const d = db()
    const base = {
      agent: 'claude',
      worktreeId: null,
      workspace: 'w',
      project: 'acme',
      state: 'working' as const,
      contextPct: null,
      taskRef: null,
      at: 1
    }
    d.noteSessions([
      { ...base, sessionId: 'one', address: 'acme/t6', parentSessionId: null },
      { ...base, sessionId: 'two', address: 'acme/t6', parentSessionId: 'one' },
      {
        ...base,
        sessionId: 'three',
        address: 'acme/t6',
        parentSessionId: 'two'
      },
      {
        ...base,
        sessionId: 'own',
        address: 'acme/own',
        parentSessionId: 'one'
      },
      {
        ...base,
        sessionId: 'loose',
        address: 'acme/loose',
        parentSessionId: null
      }
    ])
    d.chats.link(link('one', 'lead', 2))
    d.chats.link(link('own', 'other', 3))
    // Chat two only got a message from the Lead — no launch link.
    storedMessageLink(d, 'two', 'stranger', 4)
    const byId = new Map(d.chats.launchLinks().map((row) => [row.sessionId, row.parentSessionId]))
    expect(byId.get('two')).toBe('lead')
    expect(byId.get('three')).toBe('lead')
    expect(byId.get('own')).toBe('other')
    expect(byId.has('loose')).toBe(false)
  })
})

describe('chat roles (hq-chat-roles)', () => {
  it('keeps the role a chat was launched with; a relaunch with a role replaces it', () => {
    const d = db()
    expect(d.chats.roleOf('w1')).toBeNull()
    d.chats.setRole({ sessionId: 'w1', role: 'worker', at: 1 })
    d.chats.setRole({ sessionId: 'l1', role: 'lead', at: 1 })
    expect(d.chats.roleOf('w1')).toBe('worker')
    expect(d.chats.roleOf('l1')).toBe('lead')
    d.chats.setRole({ sessionId: 'w1', role: 'review', at: 2 })
    expect(d.chats.roleOf('w1')).toBe('review')
  })

  it('writes no role it does not know', () => {
    const d = db()
    d.chats.setRole({ sessionId: 'x', role: 'boss' as never, at: 1 })
    expect(d.chats.roleOf('x')).toBeNull()
  })
  it('lists the chats a chat launched since a time, not the ones it only sent work to', () => {
    const d = db()
    d.chats.link(link('worker', 'lead', 100))
    d.chats.link(link('successor', 'lead', 200))
    d.chats.link({
      sessionId: 'told',
      parentSessionId: 'lead',
      via: 'send',
      at: 300
    })
    d.chats.link(link('other', 'someone', 300))
    expect(d.chats.launchedSince('lead', 150)).toEqual(['successor'])
    expect(d.chats.launchedSince('lead', 200)).toEqual(['successor'])
    expect(d.chats.launchedSince('lead', 0).sort()).toEqual(['successor', 'worker'])
    expect(d.chats.launchedSince('lead', 201)).toEqual([])
  })
})

describe('leadsReassignedTo (T12)', () => {
  const move = (chat: string, fromLead: string, toLead: string, at: number, whole = true) => ({
    chat,
    sessionId: chat.split('/')[1],
    fromLead,
    toLead,
    toSessionId: toLead.split('/')[1] ?? '',
    at,
    whole
  })
  const leads = (d: PulseDb, names: string[]) => d.chats.leadsReassignedTo(names).map((x) => x.lead)

  it('names the Lead a whole team moved to, the latest one, by any of the old Lead names', () => {
    const d = db()
    expect(leads(d, ['hq/a'])).toEqual([])
    d.chats.moveLead(move('acme/w1', 'hq/a', 'hq/b', 1))
    expect(d.chats.leadsReassignedTo(['a-session', 'hq/a'])).toEqual([
      { lead: 'hq/b', sessionId: 'b' }
    ])
    d.chats.moveLead(move('acme/w2', 'hq/a', 'hq/c', 2))
    expect(leads(d, ['hq/a'])).toEqual(['hq/c'])
    expect(leads(d, [])).toEqual([])
  })

  // Codex 02.12: `--chats` moving part of a team leaves the old Lead in charge.
  it('a partial move hands nothing over; a Lead given chats back leads again', () => {
    const d = db()
    d.chats.moveLead(move('acme/w1', 'hq/a', 'hq/b', 1, false))
    expect(leads(d, ['hq/a'])).toEqual([])
    expect(d.chats.leadMoveOf('acme/w1', 'hq/a')).toBe('hq/b')
    d.chats.moveLead(move('acme/w2', 'hq/a', 'hq/b', 2))
    expect(leads(d, ['hq/a'])).toEqual(['hq/b'])
    d.chats.moveLead(move('acme/w2', 'hq/b', 'hq/a', 3))
    expect(leads(d, ['hq/a'])).toEqual([])
  })

  // Codex 02.12: X → A → B; a chat that was never in the team, given to A, leaves A's handover alone.
  it('an unrelated chat given to the old Lead keeps its handover', () => {
    const d = db()
    d.chats.moveLead(move('acme/w1', 'hq/x', 'hq/a', 1))
    d.chats.moveLead(move('acme/w1', 'hq/a', 'hq/b', 2))
    d.chats.moveLead(move('acme/other', 'none', 'hq/a', 3, false))
    d.chats.moveLead(move('acme/third', 'hq/c', 'hq/a', 4, false))
    expect(leads(d, ['hq/a'])).toEqual(['hq/b'])
    expect(leads(d, ['hq/x'])).toEqual(['hq/a'])
  })

  // Codex 02.12: a chat that went through no Lead still counts as the old Lead's own when it comes back.
  it('a handover ends when the old Lead takes its chat back after it had no Lead', () => {
    const d = db()
    d.chats.moveLead(move('acme/w1', 'hq/a', 'hq/b', 1))
    d.chats.moveLead(move('acme/w1', 'hq/b', 'none', 2, false))
    expect(d.chats.leadMoveOf('acme/w1', 'hq/a')).toBeNull()
    d.chats.moveLead(move('acme/w1', 'none', 'hq/a', 3, false))
    expect(leads(d, ['hq/a'])).toEqual([])
  })

  // Codex 02.12: A → B, then B's own team back to A must not leave A → B and B → A both standing.
  it('a whole team given to a Lead that handed over ends its handover', () => {
    const d = db()
    d.chats.moveLead(move('acme/w1', 'hq/a', 'hq/b', 1))
    d.chats.moveLead(move('acme/w1', 'hq/b', 'hq/c', 2, false))
    d.chats.moveLead(move('acme/w2', 'hq/b', 'hq/a', 3))
    expect(leads(d, ['hq/a'])).toEqual([])
    expect(leads(d, ['hq/b'])).toEqual(['hq/a'])
  })

  // Codex 02.12: history kept through a detach does not forward for a Lead that takes an unassigned chat.
  it('a chat taken from no Lead forwards nothing for the Leads it had before', () => {
    const d = db()
    d.chats.moveLead(move('acme/w1', 'hq/a', 'hq/b', 1, false))
    d.chats.moveLead(move('acme/w1', 'hq/b', 'none', 2, false))
    d.chats.moveLead(move('acme/w1', 'none', 'hq/c', 3, false))
    expect(d.chats.leadMoveOf('acme/w1', 'hq/a')).toBeNull()
  })

  // Why a handover outlives its chats' moves on: it says who took over from the old Lead; only giving
  // the team back to that Lead ends it.
  it('a handover ends when the old Lead gets chats back, under any of its names', () => {
    const d = db()
    // Handed over by its session id (before it had an address), given back under its address.
    d.noteSessions([
      {
        sessionId: 'a-sid',
        address: 'hq/a2',
        agent: 'claude',
        worktreeId: null,
        workspace: 'w',
        project: 'hq',
        state: 'working',
        contextPct: null,
        taskRef: null,
        parentSessionId: null,
        at: 3
      }
    ])
    d.chats.moveLead(move('acme/w3', 'a-sid', 'hq/b', 4))
    expect(leads(d, ['a-sid'])).toEqual(['hq/b'])
    d.chats.moveLead({ ...move('acme/w3', 'hq/b', 'hq/a2', 5), toSessionId: 'a-sid' })
    expect(leads(d, ['a-sid', 'hq/a2'])).toEqual([])
  })
})
