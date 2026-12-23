import { afterEach, describe, expect, it } from 'vitest'
import { agentFinishedBellItem } from '../../shared/pulse-bell'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { finishedAgentFromNotification } from '../orca-plus/pulse-bell/pulse-bell-agent-finished'
import { finishedChatJournal } from './hq-journal-adapters'
import { createHqThreads, type HqThreadsDeps } from './hq-journal-threads'
import { createHqParentReports } from './hq-parent-reports'
import type { HqChatTurns } from './hq-report-turn'

const databases: PulseDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

async function setup() {
  const db = new PulseDb(':memory:')
  databases.push(db)
  let at = 10_000
  let turns: HqChatTurns | null = { active: 'turn-1', latest: 'turn-1' }
  let onScope = () => {}
  const sent: { to: string; prompt: string }[] = []
  const leads = ['boss', 'boss2']
  const pulse: HqThreadsDeps['pulse'] = {
    record: (rows) => db.recordJournal(rows),
    list: (query) => db.listJournal(query),
    getEntry: (id) => db.getJournalEntry(id),
    noteSessions: (rows) => db.noteSessions(rows),
    getSession: (id) => db.getSession(id),
    listSessionsByAddress: (address) => db.listSessionsByAddress(address),
    listPeople: () => [],
    upsertPerson: () => {
      throw new Error('unexpected person')
    },
    deliverySession: (id) => db.chats.deliverySession(id)
  }
  const common = {
    pulse,
    enabled: () => true,
    now: () => ++at,
    openTabs: () => new Set([...leads, 'child']),
    scope: async ({ sessionId }: { sessionId?: string | null }) =>
      sessionId === 'child'
        ? {
            kind: 'room' as const,
            sessionId,
            room: 'home',
            project: 'acme',
            worktreeId: 'repo'
          }
        : { kind: 'overview' as const, sessionId: sessionId ?? null, worktreeId: 'hq' }
  }
  const deps = {
    ...common,
    parent: db.chats.reportParent,
    busy: () => false,
    deliver: async (to: string, prompt: string) => {
      sent.push({ to, prompt })
      return true
    }
  }
  const relay = createHqParentReports({
    ...deps,
    scope: async (caller) => {
      onScope()
      return deps.scope(caller)
    }
  })
  const threads = createHqThreads({
    ...common,
    onReport: relay.observe,
    turnsOf: (id) => (id === 'child' ? turns : null),
    sessionName: (id) => id,
    sessionWorkspace: () => null,
    deliver: async () => true,
    reopen: () => false,
    wait: async () => {}
  })
  for (const id of leads) {
    await threads.report({ sessionId: id }, { address: `hq/${id}`, done: 'Waiting for a worker' })
  }
  // Before the link, so this first report has no Lead to go to.
  await threads.report({ sessionId: 'child' }, { done: 'Read the task' })
  db.chats.link({ sessionId: 'child', parentSessionId: 'boss', via: 'launch', at: at++ })
  const child = { sessionId: 'child' }
  return {
    db,
    sent,
    pulse,
    relay,
    now: common.now,
    turn: (next: HqChatTurns | null) => {
      turns = next
    },
    onScope: (run: () => void) => {
      onScope = run
    },
    tell: (text: string, address = 'boss', replyTo?: string) =>
      threads.send(child, { address, text, ...(replyTo ? { replyTo } : {}) }),
    /** The Stop hook's report, naming the turn it read from the transcript. */
    hook: async (done: string, turn?: string, ask?: string) => {
      const { entry } = await threads.report(child, { done, ask, turn })
      await relay.flush()
      return entry
    },
    /** The finish the desktop notification brings, through the bell into the journal. */
    finish: async (text: string, requestId: string) => {
      const agent = finishedAgentFromNotification({
        source: 'agent-task-complete',
        agentState: 'done',
        paneKey: 'structured-agent-session-child:00000000-0000-4000-8000-000000000001',
        worktreeId: 'repo',
        agentLastAssistantMessage: text,
        structuredOrigin: {
          scope: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: 'repo',
            workspaceKind: 'git-worktree'
          },
          sessionId: 'child',
          cause: { kind: 'completion', requestId },
          journalCursor: { epoch: 'e', sequence: 1 }
        }
      } as Parameters<typeof finishedAgentFromNotification>[0])
      const item = agentFinishedBellItem(agent!)
      const { entry } = finishedChatJournal(
        {
          id: `bell-${at}`,
          kind: item.kind,
          body: item.body ?? null,
          refId: item.refId ?? null,
          createdAt: ++at
        },
        () => ({ room: 'home', project: 'acme' }) as never
      )
      pulse.record([{ ...entry!, workspace: 'home', project: 'acme' }])
      const row = pulse.list({ dedupeKey: entry!.dedupeKey!, limit: 1 })[0]
      relay.observe(row)
      await relay.flush()
      return row
    }
  }
}

const DONE = 'DONE · T5: merged, checks are green'
const CLOSING = 'Finished the merge, nothing is left to do here'

describe('a turn whose outcome the chat sent its Lead itself', () => {
  it('a report of the turn whose outcome the chat already sent is not repeated', async () => {
    const t = await setup()
    await t.tell(DONE)
    t.turn({ active: null, latest: 'turn-1' })
    await t.hook(CLOSING, 'turn-1')
    await t.finish(`${CLOSING}. The branch is deleted too.`, 'turn-1')
    expect(t.sent).toEqual([])
    expect(t.relay.pending()).toBe(false)
  })

  it("the next turn's report reaches the Lead after an own DONE", async () => {
    const t = await setup()
    await t.tell(DONE)
    t.turn({ active: null, latest: 'turn-2' })
    await t.hook(CLOSING, 'turn-2')
    await t.finish('Deployed it to staging as well, all pages answer', 'turn-2')
    expect(t.sent).toHaveLength(2)
  })

  it('a report without a turn id is forwarded as before', async () => {
    const t = await setup()
    await t.tell(DONE)
    await t.hook(CLOSING)
    expect(t.sent).toHaveLength(1)
  })

  it('a message sent outside a turn, or by a chat the host does not know, hides nothing', async () => {
    for (const turns of [null, { active: null, latest: 'turn-1' }]) {
      const t = await setup()
      t.turn(turns)
      await t.tell(DONE)
      await t.finish(CLOSING, 'turn-1')
      expect(t.sent).toHaveLength(1)
    }
  })

  it('a turn id that is not the current or latest turn is not trusted', async () => {
    const t = await setup()
    await t.tell(DONE)
    t.turn({ active: 'turn-2', latest: 'turn-2' })
    const entry = await t.hook(CLOSING, 'turn-1')
    expect(entry.dedupeKey).not.toContain('turn-1')
    expect(t.sent).toHaveLength(1)
  })

  it.each([
    ['a question for the owner', DONE, 'Release this change?', 'Merged'],
    ['a request after only a DONE', DONE, undefined, 'NEEDS DECISION · T6: ship now or wait?'],
    ['a block after only a DONE', DONE, undefined, 'BLOCKED · T6: no access to host-a'],
    ['a wait for the Lead after a DONE', DONE, undefined, '**WAITING FOR LEAD** · T6: ship?'],
    [
      'a request of another kind than the one sent',
      'BLOCKED · T5: no access to host-a',
      undefined,
      'WAITING FOR LEAD · T6: ship now or wait?'
    ],
    [
      'a DONE after only a block',
      'BLOCKED · T5: no access to host-a',
      undefined,
      'DONE · T5: the access came, merged'
    ],
    ['a note without a status', 'Started on T5, tests first', undefined, CLOSING]
  ])('%s still reaches the Lead', async (_name, own, ask, done) => {
    const t = await setup()
    await t.tell(own)
    await t.hook(done, 'turn-1', ask)
    expect(t.sent.map((x) => x.to)).toEqual(['boss'])
  })

  it('an owner question already sent as NEEDS DECISION still reaches the Lead', async () => {
    const t = await setup()
    await t.tell('NEEDS DECISION · T5: release or wait?')
    await t.hook('Merged', 'turn-1', 'Shall I release?')
    expect(t.sent).toHaveLength(1)
  })

  it('the newest outcome counts, and a quoted one does not', async () => {
    const t = await setup()
    await t.tell('BLOCKED · T5: no access to host-a')
    await t.tell(DONE)
    await t.hook('BLOCKED · T6: host-b is down', 'turn-1')
    expect(t.sent).toHaveLength(1)

    const q = await setup()
    q.turn(null)
    const { entry } = await q.tell(DONE)
    q.turn({ active: 'turn-1', latest: 'turn-1' })
    await q.tell('thanks, reading it', 'boss', entry.id)
    await q.hook(CLOSING, 'turn-1')
    expect(q.sent).toHaveLength(1)
  })

  it('a Lead that took over after the DONE gets the report', async () => {
    const t = await setup()
    await t.tell(DONE)
    t.db.chats.moveLead({
      chat: t.db.getSession('child')?.address ?? 'child',
      sessionId: 'child',
      fromLead: 'boss',
      toLead: 'boss2',
      toSessionId: 'boss2',
      at: t.now()
    })
    t.turn({ active: null, latest: 'turn-1' })
    await t.finish(CLOSING, 'turn-1')
    expect(t.sent.map((x) => x.to)).toEqual(['boss2'])
  })

  it('a DONE sent to another chat hides nothing', async () => {
    const t = await setup()
    await t.tell(DONE, 'boss2')
    await t.hook(CLOSING, 'turn-1')
    expect(t.sent.map((x) => x.to)).toEqual(['boss'])
  })

  it('a DONE recorded between the first check and the admission stops the repeat', async () => {
    const t = await setup()
    await t.tell(DONE, 'boss2')
    const other = t.pulse.list({ sessionId: 'boss2', kind: 'chat.message', limit: 1 })[0]
    let once = true
    t.onScope(() => {
      if (once) {
        once = false
        const { id: _id, ...row } = other
        t.pulse.record([
          {
            ...row,
            sessionId: 'boss',
            refId: 'boss',
            dedupeKey: `chat-send:child:late:turn:turn-1`
          }
        ])
      }
    })
    await t.hook(CLOSING, 'turn-1')
    expect(once).toBe(false)
    expect(t.sent).toEqual([])
  })

  it('re-reading a finish keeps one row, and one kept before turns has the old key', async () => {
    const place = () => ({ room: 'home', project: 'acme' }) as never
    const ref = {
      paneKey: 'structured-agent-session-child:1',
      tabId: 'structured-agent-session-child',
      worktreeId: 'repo',
      agent: 'Claude',
      full: CLOSING,
      said: CLOSING
    }
    const item = (turn?: string) => ({
      id: 'bell-1',
      kind: 'agent-finished',
      body: null,
      refId: JSON.stringify(turn ? { ...ref, turn } : ref),
      createdAt: 1
    })
    expect(finishedChatJournal(item(), place).entry?.dedupeKey).toBe('chat.report:bell-1')
    expect(finishedChatJournal(item('a:b'), place).entry?.dedupeKey).toBe(
      'chat.report:bell-1:turn:a%3Ab'
    )
  })
})
