// Custom build (hq-chain-parent, C5 30.11): a DONE the chat sent its Lead closes the tab; a DONE row without
// one closes it too and the Lead hears about it once.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HQ_JOURNAL_KIND, type HqJournalInput } from '../../shared/hq-journal'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqLastTurnLine } from './hq-done-rows'
import { hqSentReportStatus } from './hq-report-status'
import { createHqSessions, type HqSessionsService } from './hq-sessions'

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = new Date(2026, 10, 30, 12, 0).getTime()
const ROWS = (...bodies: string[]) =>
  bodies.map((body, i) => ({ title: body, body: null, at: T0 - i * MIN }))

function chat(sessionId: string): HqLiveSession {
  return {
    sessionId,
    address: `acme-api/${sessionId}`,
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: sessionId,
    state: 'done',
    midTurn: false,
    lastActivityAt: T0 - 5 * MIN,
    contextPct: 20,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker'
  }
}

function journal(over: Partial<HqJournalInput> & { sessionId: string }): HqJournalInput {
  return {
    workspace: 'acme',
    kind: HQ_JOURNAL_KIND.chatReport,
    at: T0 - 6 * MIN,
    project: 'acme-api',
    address: `acme-api/${over.sessionId}`,
    personId: null,
    title: 'turn over',
    body: 'Влит, выкатки нет',
    needs: 'nobody',
    status: 'done',
    replyTo: null,
    refKind: 'session',
    refId: over.sessionId,
    source: 'chat-report',
    dedupeKey: `${over.source ?? 'chat-report'}:${over.sessionId}:${over.at ?? 0}`,
    ...over
  }
}

describe('hqSentReportStatus (C5)', () => {
  const addr = 'acme-api/w1'
  it('reads DONE and NEEDS DECISION the chat sent, not another chat nor an old row', () => {
    expect(hqSentReportStatus(ROWS(`From ${addr}: DONE · T6 влит`), addr, T0 - HOUR)).toBe('done')
    expect(hqSentReportStatus(ROWS(`From ${addr}: BLOCKED · no key`), addr, T0 - HOUR)).toBe(
      'waiting'
    )
    expect(hqSentReportStatus(ROWS('From acme-api/w2: DONE · x'), addr, T0 - HOUR)).toBeNull()
    expect(hqSentReportStatus(ROWS(`From ${addr}: DONE · x`), addr, T0 + MIN)).toBeNull()
    expect(hqSentReportStatus(ROWS(`From ${addr}: ok, thanks`), addr, T0 - HOUR)).toBeNull()
    expect(hqSentReportStatus(ROWS(`From ${addr}: DONE · x`), null, 0)).toBeNull()
  })

  it('a plain note after a sent report does not undo it', () => {
    const rows = [
      { title: `From ${addr}: ok, thanks`, body: null, at: T0 },
      { title: `From ${addr}: NEEDS DECISION · a or b?`, body: null, at: T0 - MIN }
    ]
    expect(hqSentReportStatus(rows, addr, 0)).toBe('waiting')
  })

  it('the newest report of the chat decides; a body wins over a clipped title', () => {
    const rows = [
      { title: `From ${addr}: BLOCKED · new`, body: null, at: T0 },
      { title: `From ${addr}: DONE · old`, body: null, at: T0 - MIN }
    ]
    expect(hqSentReportStatus(rows, addr, 0)).toBe('waiting')
    const clipped = [{ title: `From ${addr}: …`, body: 'DONE · full text', at: T0 }]
    expect(hqSentReportStatus(clipped, addr, 0)).toBe('done')
  })
})

describe('hqLastTurnLine (C5)', () => {
  it('takes the last bullet under «Ход», not later sections', () => {
    const text = '# C5\n\n## Ход\n- 10:00 старт\n- 11:00 готово\n\n## Итог\n- не это\n'
    expect(hqLastTurnLine(text)).toBe('11:00 готово')
  })

  it('is null without a «Ход» section or bullets, and clips long lines', () => {
    expect(hqLastTurnLine('# C5\nnothing')).toBeNull()
    expect(hqLastTurnLine('## Ход\n\ntext only')).toBeNull()
    expect(hqLastTurnLine(`## Ход\n- ${'я'.repeat(400)}`)).toHaveLength(300)
  })
})

describe('the sweep closes a chat without a report to its Lead (C5)', () => {
  let db: PulseDb
  let live: HqLiveSession[]
  let closed: string[]
  let sent: { address: string; text: string }[]
  let doneRows: Set<string>
  let onSync: () => void
  let currentLead: string | null
  let sendFails: boolean
  let service: HqSessionsService

  beforeEach(() => {
    db = new PulseDb(':memory:')
    live = []
    closed = []
    sent = []
    doneRows = new Set()
    onSync = () => {}
    currentLead = 'claude_lead'
    sendFails = false
    db.noteSessions([
      {
        sessionId: 'claude_lead',
        address: 'acme-api/lead',
        agent: 'claude',
        worktreeId: 'r-api::/w/lead',
        workspace: 'acme',
        project: 'acme-api',
        state: 'working',
        contextPct: null,
        parentSessionId: null,
        taskRef: null,
        at: T0 - 6 * HOUR
      }
    ])
    service = createHqSessions({
      mode: () => 'off',
      enabled: () => true,
      autoHandoff: () => false,
      roomOf: async () => 'acme',
      dispatcherCaller: () => ({ cwd: '/hq' }),
      pulse: {
        list: (query) => db.listJournal(query),
        record: (inputs) => db.recordJournal(inputs),
        noteSessions: (inputs) => db.noteSessions(inputs),
        getSession: (sessionId) => db.getSession(sessionId),
        releaseAddress: (sessionId, address, at) => db.releaseSessionAddress(sessionId, address, at)
      },
      live: async () => live,
      send: async (_caller, message) => {
        if (sendFails) {
          throw new Error('not taken')
        }
        sent.push(message)
        return { ok: true } as never
      },
      workspaceFor: async () => ({ worktreeId: 'r-api::/w/api', name: 'Acme API' }),
      launch: async (worktreeId) => ({ ok: true, sessionId: 'new', worktreeId }),
      limit: async () => true,
      nameChat: async () => {},
      deliver: async () => true,
      offers: () => [],
      startHandoff: async () => ({ ok: true }),
      planLeads: async () => [],
      launchedBy: () => null,
      reassignLead: async () => ({ ok: true, moved: 0 }),
      closeChat: async (sessionId) => {
        closed.push(sessionId)
        return true
      },
      cleanupMode: () => 'on',
      planRowChats: () => new Set(['other', ...doneRows]),
      doneRowChats: async () => doneRows,
      doneRowNote: async (sessionId) =>
        sessionId === 'rowdone' ? 'T6: проверка типов 0 ошибок' : null,
      launchOf: () => ({ by: 'claude_lead', at: T0 - 5 * HOUR }),
      reportLeadOf: (sessionId) => db.chats.reportParent(sessionId)?.sessionId ?? currentLead,
      leadSuccessorOf: (sessionId) => db.chats.supervisorSuccessor(sessionId),
      coldChatHandoff: () => false,
      contextTokens: async () => 10_000,
      sync: async () => onSync(),
      now: () => T0,
      log: () => {}
    } as Parameters<typeof createHqSessions>[0])
  })

  afterEach(() => db.close())

  it('holds a worker through report delivery and closes only a finished, accepted turn', async () => {
    const sessionId = 'worker'
    live = [chat(sessionId)]
    db.recordJournal([journal({ sessionId, body: 'Done: DONE · shipped' })])
    const report = db.listJournal({ sessionId, kind: HQ_JOURNAL_KIND.chatReport })[0]
    const job = journal({
      sessionId,
      kind: 'chat.report-delivery',
      source: 'worker-report',
      status: 'open',
      replyTo: report.id,
      dedupeKey: `worker-report:${report.id}`
    })
    db.recordJournal([job])
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    db.recordJournal([{ ...job, status: 'done' }])
    await service.sweep({ run: true })
    expect(closed).toEqual([sessionId])
  })

  it('keeps a worker waiting on its lead even if its row was marked done', async () => {
    live = [chat('worker')]
    doneRows.add('worker')
    db.recordJournal([
      journal({ sessionId: 'worker', body: 'Done: WAITING FOR LEAD · Pick a version' })
    ])
    await service.sweep({ run: true })
    expect(closed).toEqual([])
  })

  it.each(['claude_lead', 'successor', 'peer'])(
    'a DONE sent to %s clears the lead wait only for the supervisor',
    async (recipient) => {
      const sessionId = 'later'
      live = [chat(sessionId)]
      db.recordJournal([
        journal({ sessionId, body: 'Done: WAITING FOR LEAD · choose', at: T0 - 8 * MIN }),
        journal({
          sessionId: recipient,
          dedupeKey:
            recipient === 'successor'
              ? `chat-send:${sessionId}:lead:claude_lead:a`
              : `chat-send:${sessionId}:a`,
          source: 'chat-send',
          kind: HQ_JOURNAL_KIND.chatMessage,
          title: 'From acme-api/later: DONE',
          body: 'DONE · released',
          at: T0 - 6 * MIN
        }),
        journal({ sessionId, source: 'chat-finished', body: 'Verified', at: T0 - 5 * MIN })
      ])
      await service.sweep({ run: true })
      expect(closed).toEqual(recipient === 'peer' ? [] : [sessionId])
    }
  )

  it('a DONE the chat sent its Lead closes the tab, the Lead is not told again', async () => {
    db.recordJournal([
      journal({ sessionId: 'sentdone' }),
      journal({
        sessionId: 'sentdone',
        kind: HQ_JOURNAL_KIND.chatMessage,
        source: 'chat-send',
        address: 'acme-api/lead',
        title: 'From acme-api/sentdone: DONE · T6 влит',
        body: 'DONE · T6 влит',
        needs: 'agent:acme-api/lead',
        at: T0 - 6 * MIN
      }),
      journal({ sessionId: 'silent' })
    ])
    live = [chat('sentdone'), chat('silent')]
    await service.sweep({ run: true })
    expect(closed).toEqual(['sentdone'])
    expect(sent).toEqual([])
  })

  it('a sent DONE keeps the freshness check: an older turn report alone does not close the chat', async () => {
    db.noteSessions([
      {
        sessionId: 'sentdone',
        address: 'acme-api/sentdone',
        agent: 'claude',
        worktreeId: 'r-api::/w/api',
        workspace: 'acme',
        project: 'acme-api',
        state: 'done',
        contextPct: null,
        parentSessionId: 'claude_lead',
        taskRef: null,
        at: T0 - 5 * MIN
      }
    ])
    db.recordJournal([
      journal({ sessionId: 'sentdone', at: T0 - HOUR }),
      journal({
        sessionId: 'sentdone',
        kind: HQ_JOURNAL_KIND.chatMessage,
        source: 'chat-send',
        address: 'acme-api/lead',
        title: 'From acme-api/sentdone: DONE · T6 влит',
        body: 'DONE · T6 влит',
        needs: 'agent:acme-api/lead',
        at: T0 - 6 * MIN
      })
    ])
    live = [chat('sentdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual([])
  })

  it('a NEEDS DECISION that lands while the close is checked keeps the chat open', async () => {
    doneRows = new Set(['rowdone'])
    db.recordJournal([journal({ sessionId: 'rowdone' })])
    onSync = () => {
      onSync = () => {}
      db.recordJournal([
        journal({
          sessionId: 'rowdone',
          kind: HQ_JOURNAL_KIND.chatMessage,
          source: 'chat-send',
          title: 'From acme-api/rowdone: NEEDS DECISION · a or b?',
          body: 'NEEDS DECISION · a or b?',
          at: T0 - 4 * MIN
        })
      ])
    }
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(sent).toEqual([])
  })

  it('a DONE row without a sent report closes the tab and tells the Lead once', async () => {
    doneRows = new Set(['rowdone'])
    db.recordJournal([journal({ sessionId: 'rowdone' })])
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual(['rowdone'])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.address).toBe('acme-api/lead')
    expect(sent[0]?.text).toContain('T6 закончен без отчёта: проверка типов 0 ошибок')
  })

  it('a chat finished without a report tells its current Lead', async () => {
    currentLead = null
    doneRows = new Set(['rowdone'])
    const seen = (sessionId: string, address: string) => ({
      sessionId,
      address,
      agent: 'claude',
      worktreeId: 'r-api::/w/api',
      workspace: 'acme',
      project: 'acme-api',
      state: 'done' as const,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at: T0 - 6 * MIN
    })
    db.noteSessions([seen('rowdone', 'acme-api/rowdone'), seen('new_lead', 'acme-api/lead-2')])
    db.chats.link({
      sessionId: 'rowdone',
      parentSessionId: 'claude_lead',
      via: 'launch',
      at: T0 - 5 * HOUR
    })
    db.chats.moveLead({
      chat: 'acme-api/rowdone',
      sessionId: 'rowdone',
      fromLead: 'acme-api/lead',
      toLead: 'acme-api/lead-2',
      toSessionId: 'new_lead',
      at: T0 - HOUR
    })
    db.recordJournal([journal({ sessionId: 'rowdone' })])
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual(['rowdone'])
    expect(sent.map((message) => message.address)).toEqual(['acme-api/lead-2'])
  })

  const seen = (
    sessionId: string,
    address: string,
    over: Partial<Parameters<PulseDb['noteSessions']>[0][number]> = {}
  ) => ({
    sessionId,
    address,
    agent: 'claude',
    worktreeId: 'r-api::/w/api',
    workspace: 'acme',
    project: 'acme-api',
    state: 'done' as const,
    contextPct: null,
    parentSessionId: null,
    taskRef: null,
    at: T0 - 6 * MIN,
    ...over
  })

  it.each([
    ['new_lead', true],
    // The Lead that got the DONE handed over before the sweep looked.
    ['claude_lead', true],
    ['peer', false]
  ])("a DONE sent to the new Lead settles the chat's report (%s)", async (to, settles) => {
    currentLead = null
    db.noteSessions([
      seen('later', 'acme-api/later'),
      seen('new_lead', 'acme-api/lead-2'),
      seen('peer', 'acme-api/peer')
    ])
    db.chats.link({
      sessionId: 'later',
      parentSessionId: 'claude_lead',
      via: 'launch',
      at: T0 - 5 * HOUR
    })
    // The whole work went over; this chat has no move of its own, so its launcher is still the old Lead.
    db.chats.recordHandover({
      fromLead: 'acme-api/lead',
      toLead: 'acme-api/lead-2',
      toSessionId: 'new_lead',
      at: T0 - HOUR
    })
    db.recordJournal([
      journal({ sessionId: 'later', body: 'Done: WAITING FOR LEAD · choose', at: T0 - 8 * MIN }),
      journal({
        sessionId: to,
        dedupeKey: 'chat-send:later:a',
        source: 'chat-send',
        kind: HQ_JOURNAL_KIND.chatMessage,
        title: 'From acme-api/later: DONE',
        body: 'DONE · released',
        at: T0 - 6 * MIN
      }),
      journal({
        sessionId: 'later',
        source: 'chat-finished',
        body: 'Verified',
        at: T0 - 5 * MIN
      })
    ])
    live = [chat('later')]
    await service.sweep({ run: true })
    expect(closed).toEqual(settles ? ['later'] : [])
  })

  describe('no current Lead', () => {
    const notes = () =>
      db
        .listJournal({ sessionId: 'rowdone', kind: HQ_JOURNAL_KIND.sessionPlan })
        .map((row) => row.title)

    beforeEach(() => {
      currentLead = null
      doneRows = new Set(['rowdone'])
      db.noteSessions([seen('rowdone', 'acme-api/rowdone')])
      db.recordJournal([journal({ sessionId: 'rowdone' })])
      live = [chat('rowdone')]
    })

    it('a finished chat with no current Lead tells its open launcher', async () => {
      await service.sweep({ run: true })
      expect(closed).toEqual(['rowdone'])
      expect(sent.map((message) => message.address)).toEqual(['acme-api/lead'])
      expect(notes()).toEqual([])
    })

    it.each([
      ['closed', { state: 'closed' as const }],
      ['in another room', { workspace: 'other-room' }],
      ['the chat before it', { address: 'acme-api/rowdone' }]
    ])('a launcher that is %s is not told, the journal keeps the line', async (_name, over) => {
      const lead = db.getSession('claude_lead')
      if (!lead) {
        throw new Error('missing lead')
      }
      db.noteSessions([{ ...lead, ...over, at: T0 }])
      await service.sweep({ run: true })
      expect(closed).toEqual(['rowdone'])
      expect(sent).toEqual([])
      expect(notes()).toEqual([
        expect.stringContaining('T6 закончен без отчёта: проверка типов 0 ошибок')
      ])
    })

    it('a line that could not be sent stays in the journal', async () => {
      sendFails = true
      await service.sweep({ run: true })
      expect(closed).toEqual(['rowdone'])
      expect(notes()).toHaveLength(1)
    })
  })

  it('keeps a closed Lead in History when a DONE worker left no report', async () => {
    doneRows = new Set(['rowdone'])
    const lead = db.getSession('claude_lead')
    if (!lead) {
      throw new Error('missing lead')
    }
    db.noteSessions([{ ...lead, state: 'closed', at: T0 }])
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual(['rowdone'])
    expect(sent).toEqual([])
    expect(
      db.listJournal({ sessionId: 'rowdone', kind: HQ_JOURNAL_KIND.sessionPlan })
    ).toHaveLength(1)
  })

  it('a DONE row whose last turn never reached the journal closes too', async () => {
    doneRows = new Set(['rowdone'])
    db.noteSessions([
      {
        sessionId: 'rowdone',
        address: 'acme-api/rowdone',
        agent: 'claude',
        worktreeId: 'r-api::/w/api',
        workspace: 'acme',
        project: 'acme-api',
        state: 'done',
        contextPct: null,
        parentSessionId: 'claude_lead',
        taskRef: null,
        at: T0 - 5 * MIN
      }
    ])
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual(['rowdone'])
    expect(sent).toHaveLength(1)
  })

  it('a NEEDS DECISION sent after DONE closing words keeps the chat open', async () => {
    doneRows = new Set(['rowdone'])
    db.recordJournal([
      journal({ sessionId: 'rowdone', body: 'DONE · T6', at: T0 - 6.5 * MIN }),
      journal({
        sessionId: 'rowdone',
        kind: HQ_JOURNAL_KIND.chatMessage,
        source: 'chat-send',
        title: 'From acme-api/rowdone: NEEDS DECISION · a or b?',
        body: 'NEEDS DECISION · a or b?',
        at: T0 - 6 * MIN
      })
    ])
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual([])
  })

  it('a chat that asks the owner (NEEDS DECISION sent) stays open and tells nobody', async () => {
    doneRows = new Set(['rowdone'])
    db.recordJournal([
      journal({ sessionId: 'rowdone' }),
      journal({
        sessionId: 'rowdone',
        kind: HQ_JOURNAL_KIND.chatMessage,
        source: 'chat-send',
        title: 'From acme-api/rowdone: NEEDS DECISION · a or b?',
        body: 'NEEDS DECISION · a or b?',
        at: T0 - 6 * MIN
      })
    ])
    live = [chat('rowdone')]
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(sent).toEqual([])
  })
})
