import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HQ_JOURNAL_KIND, type HqJournalInput } from '../../shared/hq-journal'
import type { HqLiveSession, HqSessionDispatchMode } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { HqNotDeliveredError } from '../hq-journal/hq-journal-send'
import { createHqSessions, type HqHandoffOfferRef, type HqSessionsService } from './hq-sessions'

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = new Date(2026, 9, 24, 15, 0).getTime()

let db: PulseDb
let clock: number
let mode: HqSessionDispatchMode
let auto: boolean
let journalOn: boolean
let live: HqLiveSession[]
let offers: HqHandoffOfferRef[]
let sent: { address: string; text: string }[]
let sendFails: boolean | 'after-delivery'
let limitFails: boolean
let delivery: 'yes' | 'no' | 'unknown'
let launched: string[]
let delivered: { sessionId: string; prompt: string }[]
// Custom build (hq-chat-roles): the thread a new chat already holds when its first turn goes in.
let addressAtDelivery: (string | null)[]
let handoffs: string[]
/** What the sweep's own look for handoffs turns up. */
let foundBySweep: HqHandoffOfferRef[]
let planLines: { file: string; current: string[]; was: string[]; text?: string }[]
let launchParents: Record<string, string>
let reassigns: { from: string; to: string }[]
let quiet: (boolean | undefined)[]
let reassignFails: boolean
let startResult: { ok: true } | { ok: false; error: string; skipped?: true }
let startThrows = false
let notStarted: { id: string; why: string }[]
let closed: string[]
/** Why the close refuses a chat for its queue; null when nothing waits. */
let queueHold: string | null
/** Runs once the sweep listed the chats, before it acts on any. */
let duringSweep: (() => void) | null
let detaches: string[]
let service: HqSessionsService

function chat(over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId: 'claude_old',
    address: 'acme-api/refunds',
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: 'refunds',
    state: 'done',
    midTurn: false,
    lastActivityAt: clock - 2 * HOUR,
    contextPct: 20,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: null,
    ...over
  }
}

function report(sessionId: string, at: number, title: string, needs = 'nobody'): HqJournalInput {
  return {
    workspace: 'acme',
    kind: HQ_JOURNAL_KIND.chatReport,
    at,
    project: 'acme-api',
    address: 'acme-api/refunds',
    sessionId,
    personId: null,
    title,
    body: `Done: ${title}`,
    needs,
    status: needs === 'nobody' ? 'done' : 'open',
    replyTo: null,
    refKind: 'session',
    refId: sessionId,
    source: 'chat-report',
    dedupeKey: `chat-report:${sessionId}:${at}`
  }
}

function noteOld(at: number): void {
  db.noteSessions([
    {
      sessionId: 'claude_old',
      address: 'acme-api/refunds',
      agent: 'claude',
      worktreeId: 'r-api::/w/api',
      workspace: 'acme',
      project: 'acme-api',
      state: 'done',
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      at
    }
  ])
}

beforeEach(() => {
  db = new PulseDb(':memory:')
  clock = T0
  mode = 'on'
  auto = false
  journalOn = true
  live = []
  offers = []
  sent = []
  sendFails = false
  delivery = 'yes'
  limitFails = false
  launched = []
  delivered = []
  addressAtDelivery = []
  handoffs = []
  foundBySweep = []
  planLines = []
  launchParents = {}
  reassigns = []
  quiet = []
  reassignFails = false
  startResult = { ok: true }
  startThrows = false
  notStarted = []
  closed = []
  queueHold = null
  duringSweep = null
  detaches = []
  held = null
  service = createHqSessions({
    mode: () => mode,
    enabled: () => journalOn,
    autoHandoff: () => auto,
    roomOf: async (project) => (project === 'kite' ? 'hobby' : 'acme'),
    dispatcherCaller: () => ({ cwd: '/hq' }),
    pulse: {
      list: (query) => db.listJournal(query),
      record: (inputs) => db.recordJournal(inputs),
      noteSessions: (inputs) => db.noteSessions(inputs),
      getSession: (sessionId) => db.getSession(sessionId),
      releaseAddress: (sessionId, address, at) => db.releaseSessionAddress(sessionId, address, at),
      linkChat: (input) => void db.chats.link(input)
    },
    live: async () => live,
    subagentsHold: () => held,
    send: async (_caller, message) => {
      if (sendFails === 'after-delivery') {
        throw new Error('The message was delivered but not recorded.')
      }
      if (sendFails) {
        throw new HqNotDeliveredError('the chat is closed')
      }
      sent.push(message)
      const [entry] = db.listJournal({ limit: 1 })
      return { entry: entry!, sessionId: 'claude_old', reopened: false }
    },
    workspaceFor: async (project, worktreeId) =>
      project === 'acme-api'
        ? { worktreeId: worktreeId ?? 'r-api::/w/api', name: 'Acme API' }
        : null,
    launch: async (worktreeId) => {
      launched.push(worktreeId)
      return { ok: true, sessionId: `claude_new${launched.length}`, worktreeId }
    },
    limit: async () => !limitFails,
    nameChat: async () => {},
    deliver: async (sessionId, prompt) => {
      if (delivery === 'unknown') {
        throw new Error('Outcome unknown')
      }
      if (delivery === 'no') {
        return false
      }
      addressAtDelivery.push(db.getSession(sessionId)?.address ?? null)
      delivered.push({ sessionId, prompt })
      return true
    },
    offers: () => offers,
    findHandoffs: async () => {
      offers = [...offers, ...foundBySweep]
    },
    startHandoff: async (offerId) => {
      handoffs.push(offerId)
      if (startThrows) {
        throw new Error('resolve failed')
      }
      return startResult
    },
    handoffNotStarted: (id, why) => notStarted.push({ id, why }),
    planLeads: async () => {
      duringSweep?.()
      return planLines.map((line) => ({ text: '', ...line }))
    },
    launchedBy: (sessionId) => launchParents[sessionId] ?? null,
    reassignLead: async (from, to, _chats, quietOldLead) => {
      quiet.push(quietOldLead)
      if (reassignFails) {
        return { ok: false, error: 'boom' }
      }
      // Why: the detach of a launched successor (to none) is its own step, counted apart.
      if (to === 'none') {
        detaches.push(from)
        return { ok: true, moved: 1 }
      }
      reassigns.push({ from, to })
      return { ok: true, moved: 2 }
    },
    queueHold: async () => queueHold,
    closeChat: async (sessionId) => {
      if (queueHold) {
        return false
      }
      closed.push(sessionId)
      return true
    },
    sync: async () => {},
    now: () => clock,
    log: () => {}
  })
})

afterEach(() => db.close())

// HX T1: the subagents the host says still run in the chat under check.
let held: string | null = null
const rows = (kind: string) => db.listJournal({ kind, oldestFirst: true })

describe('HQ+ session dispatcher', () => {
  it('in report mode only writes what it would do', async () => {
    mode = 'report'
    live = [chat()]
    const result = await service.dispatch(
      { cwd: '/w/api' },
      {
        address: 'acme-api/refunds',
        prompt: 'Cap partial refunds'
      }
    )
    expect(result).toMatchObject({ acted: false, decision: { kind: 'continue' } })
    expect(sent).toEqual([])
    expect(rows(HQ_JOURNAL_KIND.sessionPlan).map((row) => row.title)).toEqual([
      'Would continue acme-api/refunds in its chat — «refunds»: context 20%, active 2.0 h ago'
    ])
  })

  it('continues the thread in its chat, and takes it over when that chat will not', async () => {
    db.recordJournal([report('claude_old', clock - 2 * HOUR, 'Refund cap drafted')])
    live = [chat()]
    const continued = await service.dispatch(
      { cwd: '/w/api' },
      {
        address: 'acme-api/refunds',
        prompt: 'Add the test for two partial refunds'
      }
    )
    expect(continued).toMatchObject({ acted: true, sessionId: 'claude_old' })
    expect(sent).toEqual([
      { address: 'acme-api/refunds', text: 'Add the test for two partial refunds' }
    ])
    expect(rows(HQ_JOURNAL_KIND.sessionContinue)).toHaveLength(1)

    noteOld(clock - 2 * HOUR)
    sendFails = true
    const taken = await service.dispatch(
      { cwd: '/w/api' },
      {
        address: 'acme-api/refunds',
        prompt: 'Ship it'
      }
    )
    expect(taken).toMatchObject({
      acted: true,
      sessionId: 'claude_new1',
      decision: { kind: 'new', seedFrom: 'claude_old' }
    })
    expect(launched).toEqual(['r-api::/w/api'])
    expect(delivered[0].prompt).toContain('Refund cap drafted')
    expect(delivered[0].prompt).toContain('orca hq thread acme-api/refunds')
    expect(addressAtDelivery).toEqual(['acme-api/refunds'])
    expect(db.getSession('claude_new1')).toMatchObject({
      address: 'acme-api/refunds',
      parentSessionId: 'claude_old',
      state: 'working'
    })
    expect(rows(HQ_JOURNAL_KIND.sessionOpen)).toHaveLength(1)
  })

  it.each(['phone-unsent', 'lead-batch', 'worker-report-recovery'])(
    'a new chat hears the old one’s report, never the owner’s %s card written after it',
    async (source) => {
      db.recordJournal([
        report('claude_old', clock - 2 * HOUR, 'Refund cap drafted'),
        {
          ...report('claude_old', clock - HOUR, 'Not sent: Wipe the ledger', 'owner:reply'),
          source,
          dedupeKey: `${source}:1`
        }
      ])
      live = [chat()]
      noteOld(clock - 2 * HOUR)
      sendFails = true
      await service.dispatch({ cwd: '/w/api' }, { address: 'acme-api/refunds', prompt: 'Ship it' })
      expect(delivered[0].prompt).toContain('Refund cap drafted')
      expect(delivered[0].prompt).not.toContain('Wipe the ledger')
    }
  )

  // Custom build (hq-chat-roles): an empty chat left on the thread would be continued with full access.
  it('releases a refused successor but keeps the thread if acknowledgement was lost', async () => {
    db.recordJournal([report('claude_old', clock - 2 * HOUR, 'Refund cap drafted')])
    live = [chat()]
    noteOld(clock - 2 * HOUR)
    sendFails = true
    const send = () =>
      service.dispatch({ cwd: '/w/api' }, { address: 'acme-api/refunds', prompt: 'Ship it' })
    delivery = 'no'
    await expect(send()).rejects.toThrow('did not take')
    expect(db.chats.liveSessionOf('claude_old')).toBe('claude_old')
    expect(db.getSession('claude_new1')).toMatchObject({
      address: null,
      state: 'closed',
      parentSessionId: null
    })
    delivery = 'unknown'
    await expect(send()).rejects.toThrow('Outcome unknown')
    expect(db.chats.liveSessionOf('claude_old')).toBe('claude_new2')
  })

  it('gives the thread back when the new chat cannot be switched to Full access', async () => {
    // Why seeded: a chat the old one cannot take is started from it, with its parent link.
    db.recordJournal([report('claude_old', clock - 2 * HOUR, 'Refund cap drafted')])
    live = [chat()]
    noteOld(clock - 2 * HOUR)
    sendFails = true
    limitFails = true
    await expect(
      service.dispatch({ cwd: '/w/api' }, { address: 'acme-api/refunds', prompt: 'Ship it' })
    ).rejects.toThrow('could not be switched to Full access')
    expect(delivered).toEqual([])
    expect(db.getSession('claude_new1')).toMatchObject({
      address: null,
      parentSessionId: null,
      state: 'closed'
    })
    expect(db.listSessionsByAddress('acme-api/refunds').map((row) => row.sessionId)).toEqual([
      'claude_old'
    ])
    // Custom build (hq-handoff-parked, T7): the chat it was seeded from is not parked on it.
    expect(db.chats.liveSessionOf('claude_old')).toBe('claude_old')

    limitFails = false
    const next = await service.dispatch(
      { cwd: '/w/api' },
      { address: 'acme-api/refunds', prompt: 'Ship it' }
    )
    expect(next).toMatchObject({ acted: true, sessionId: 'claude_new2' })
    expect(db.listSessionsByAddress('acme-api/refunds').map((s) => s.sessionId)).toEqual([
      'claude_new2',
      'claude_old'
    ])
    expect(db.chats.liveSessionOf('claude_old')).toBe('claude_new2')
  })

  it('queues work while the thread’s chat is mid-turn, and the sweep starts it afterwards', async () => {
    live = [chat({ state: 'working', midTurn: true, lastActivityAt: clock - MIN })]
    const queued = await service.dispatch(
      { cwd: '/w/api' },
      {
        address: 'acme-api/refunds',
        prompt: 'Cap partial refunds'
      }
    )
    expect(queued).toMatchObject({ acted: true, decision: { kind: 'queue' } })
    expect(rows(HQ_JOURNAL_KIND.sessionQueued)).toMatchObject([
      { needs: 'agent:acme-api/refunds', status: 'open', body: 'Cap partial refunds' }
    ])
    expect((await service.sweep({ run: true })).actions).toEqual([])

    live = [chat({ contextPct: 70 })]
    const swept = await service.sweep({ run: true })
    expect(swept.actions).toMatchObject([{ kind: 'drain', decision: { kind: 'new' } }])
    expect(launched).toHaveLength(1)
    expect(delivered[0].prompt).toContain('Cap partial refunds')
    expect(rows(HQ_JOURNAL_KIND.sessionQueued)[0]?.status).toBe('done')
  })

  it('a chat a dispatch opens is started by the agent that asked, at once or from the queue; the owner’s stays his (TR1)', async () => {
    const work = { address: 'acme-api/refunds', prompt: 'Do T7' }
    await service.dispatch({ sessionId: 'claude_agent' }, work)
    expect(db.chats.isAgentOpened('claude_new1')).toBe(true)
    expect(db.chats.list().links[0]?.parentSessionId).toBe('claude_agent')
    await service.dispatch({ cwd: '/hq' }, { ...work, address: 'acme-api/payouts' })
    expect(db.chats.isAgentOpened('claude_new2')).toBe(false)
    // The thread's chat is gone by the time the queued work goes out.
    live = [chat({ address: 'acme-api/taxes', midTurn: true, state: 'working' })]
    await service.dispatch({ sessionId: 'claude_agent' }, { ...work, address: 'acme-api/taxes' })
    live = []
    await service.sweep({ run: true })
    expect(launched).toHaveLength(3)
    expect(db.chats.isAgentOpened('claude_new3')).toBe(true)
  })

  // Custom build (hq-handoff-once, owner 27.11): the message may be in the chat already.
  it('opens no new chat when the send failed after the chat took the message', async () => {
    db.recordJournal([report('claude_old', clock - 2 * HOUR, 'Refund cap drafted')])
    live = [chat()]
    noteOld(clock - 2 * HOUR)
    sendFails = 'after-delivery'
    await expect(
      service.dispatch({ cwd: '/w/api' }, { address: 'acme-api/refunds', prompt: 'Ship it' })
    ).rejects.toThrow('delivered but not recorded')
    expect(launched).toEqual([])
  })

  it('opens one new chat on a thread when two dispatches race (hq-handoff-once)', async () => {
    db.recordJournal([report('claude_old', clock - 2 * HOUR, 'Refund cap drafted')])
    live = [chat({ contextPct: 70 })]
    noteOld(clock - 2 * HOUR)
    const both = await Promise.allSettled([
      service.dispatch({ cwd: '/w/api' }, { address: 'acme-api/refunds', prompt: 'A' }),
      service.dispatch({ cwd: '/w/api' }, { address: 'acme-api/refunds', prompt: 'B' })
    ])
    expect(launched).toHaveLength(1)
    // The second piece of work waits for the new chat instead of being dropped.
    expect(both.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
    const decisions = both.map((result) =>
      result.status === 'fulfilled' ? result.value.decision?.kind : null
    )
    expect(decisions.sort()).toEqual(['new', 'queue'])
    expect(rows(HQ_JOURNAL_KIND.sessionQueued)).toHaveLength(1)
  })

  it('lets a chat of another room hand work to a thread', async () => {
    live = [chat()]
    const sent = await service.dispatch(
      { cwd: '/w/kite' },
      { address: 'acme-api/refunds', prompt: 'x', dryRun: true }
    )
    expect(sent.decision).toMatchObject({ kind: 'continue', address: 'acme-api/refunds' })
  })

  it('starts a handoff nobody took up; report mode notes it once', async () => {
    offers = [{ id: 'h1', sessionId: 'claude_old', raisedAt: clock - MIN, limitStopped: false }]
    live = [chat()]
    expect((await service.sweep({ run: true })).actions).toEqual([])
    clock += 5 * MIN
    mode = 'report'
    await service.sweep({ run: true })
    await service.sweep({ run: true })
    expect(handoffs).toEqual([])
    expect(rows(HQ_JOURNAL_KIND.sessionPlan)).toHaveLength(1)
    mode = 'on'
    await service.sweep({ run: true })
    expect(handoffs).toEqual(['h1'])
    // The evening count of manual routing tells this start from a hand one by its row.
    expect(rows(HQ_JOURNAL_KIND.sessionOpen).map((row) => row.dedupeKey)).toEqual([
      'session.open:handoff:h1'
    ])
  })

  describe('the new chat after a handoff, by its own switch (18.13)', () => {
    const offer = (over: Partial<HqHandoffOfferRef> = {}): HqHandoffOfferRef => ({
      id: 'h1',
      sessionId: 'claude_old',
      raisedAt: clock - 30_000,
      limitStopped: false,
      ...over
    })
    // The launcher drops an offer it started, so a later sweep no longer sees it.
    const takeUp = (): void => {
      offers = offers.filter((candidate) => !handoffs.includes(candidate.id))
    }

    beforeEach(() => {
      auto = true
      mode = 'report'
      live = [chat()]
    })

    it('starts one new chat per handoff, in report mode and with the dispatcher off', async () => {
      offers = [offer()]
      await service.sweep({ run: true })
      takeUp()
      await service.sweep({ run: true })
      expect(handoffs).toEqual(['h1'])
      expect(rows(HQ_JOURNAL_KIND.sessionPlan)).toEqual([])
      expect(rows(HQ_JOURNAL_KIND.sessionOpen).map((row) => row.dedupeKey)).toEqual([
        'session.open:handoff:h1'
      ])

      mode = 'off'
      offers = [offer({ id: 'h2', sessionId: 'claude_two' })]
      await service.sweep({ run: true })
      expect(handoffs).toEqual(['h1', 'h2'])
    })

    // Custom build (hq-handoff-once, owner 27.11): the owner's «New session» card is the fallback only.
    it('shows the owner the offer only when the start failed, not when it was a duplicate', async () => {
      offers = [offer()]
      startResult = {
        ok: false,
        error: 'This chat is already continued in claude_new.',
        skipped: true
      }
      await service.sweep({ run: true })
      expect(notStarted).toEqual([])
      startResult = { ok: false, error: 'no host' }
      await service.sweep({ run: true })
      expect(notStarted).toEqual([{ id: 'h1', why: 'no host' }])
      offers = [offer({ id: 'h2', limitStopped: true })]
      await service.sweep({ run: true })
      expect(notStarted.at(-1)).toMatchObject({ id: 'h2', why: expect.stringContaining('limit') })
    })

    it('starts a handoff its own look found, and only a run looks (T19)', async () => {
      foundBySweep = [offer()]
      await service.sweep({ run: false })
      expect(offers).toEqual([])
      await service.sweep({ run: true })
      expect(handoffs).toEqual(['h1'])
    })

    it('shows the owner a terminal chat’s handoff, which nothing starts by itself (T19)', async () => {
      offers = [offer({ sessionId: null })]
      await service.sweep({ run: true })
      expect(handoffs).toEqual([])
      expect(notStarted).toEqual([{ id: 'h1', why: expect.stringContaining('terminal') }])
    })

    it('shows the owner the offer when the start threw', async () => {
      offers = [offer()]
      startThrows = true
      await service.sweep({ run: true })
      expect(notStarted).toEqual([{ id: 'h1', why: 'resolve failed' }])
    })

    it('two sweeps at once start it once', async () => {
      offers = [offer()]
      await Promise.all([service.sweep({ run: true }), service.sweep({ run: true })])
      expect(handoffs).toEqual(['h1'])
    })

    it('starts it beside the chat on the owner’s screen', async () => {
      offers = [offer({ raisedAt: clock })]
      live = [chat({ onScreen: true, ownerAt: clock })]
      await service.sweep({ run: true })
      expect(handoffs).toEqual(['h1'])
    })

    it('does not start one the owner already took up with the button', async () => {
      offers = [offer()]
      // The button started it a moment ago: the launcher no longer lists the offer.
      offers = []
      await service.sweep({ run: true })
      expect(handoffs).toEqual([])
      expect(rows(HQ_JOURNAL_KIND.sessionOpen)).toEqual([])
    })

    it('waits while its chat is stopped on a limit, and goes once the limit lifts', async () => {
      offers = [offer({ limitStopped: true })]
      await service.sweep({ run: true })
      expect(handoffs).toEqual([])
      offers = [offer()]
      await service.sweep({ run: true })
      expect(handoffs).toEqual(['h1'])
    })

    it('switched off, leaves the handoff to the dispatcher’s mode', async () => {
      auto = false
      offers = [offer({ raisedAt: clock - 5 * MIN })]
      await service.sweep({ run: true })
      expect(handoffs).toEqual([])
      expect(rows(HQ_JOURNAL_KIND.sessionPlan)).toHaveLength(1)
    })

    it('with the journal off, starts it and writes nothing', async () => {
      journalOn = false
      offers = [offer()]
      await service.sweep({ run: true })
      expect(handoffs).toEqual(['h1'])
      expect(rows(HQ_JOURNAL_KIND.sessionOpen)).toEqual([])
    })
  })

  it('reports work waiting on a thread no chat is on', async () => {
    db.recordJournal([
      {
        ...report('claude_old', clock - 20 * MIN, 'Bob answered'),
        kind: HQ_JOURNAL_KIND.personReply,
        needs: 'agent:acme-api/refunds',
        status: 'open',
        dedupeKey: 'reply-1'
      }
    ])
    live = [chat({ tabOpen: false, state: 'closed' })]
    const result = await service.sweep()
    expect(result.actions).toMatchObject([{ kind: 'lost', address: 'acme-api/refunds' }])
    live = [chat()]
    clock += MIN
    expect((await service.sweep()).actions).toEqual([])
  })

  it('lets a chat close only once its last turn is in the journal, and notes the close', async () => {
    noteOld(clock - 13 * HOUR)
    live = [chat({ midTurn: true, state: 'waiting' })]
    expect(await service.mayClose('claude_old', 'cleanup')).toEqual({
      ok: false,
      why: 'its turn has not ended'
    })
    live = []
    expect(await service.mayClose('claude_old', 'cleanup')).toEqual({
      ok: false,
      why: 'noReport: its last turn has no report in the journal yet'
    })
    db.recordJournal([report('claude_old', clock - 13 * HOUR, 'Refund cap merged')])
    expect(await service.mayClose('claude_old', 'cleanup')).toEqual({ ok: true })
    expect(rows(HQ_JOURNAL_KIND.sessionClose)[0]?.title).toBe('Closed to History: quiet 13 h')
    expect(await service.mayClose('claude_old', 'cleanup')).toEqual({ ok: true })
    expect(rows(HQ_JOURNAL_KIND.sessionClose)).toHaveLength(1)
    // A lagging replay of this same turn must not reopen it. Actual new work still can.
    noteOld(clock - 13 * HOUR)
    expect(db.getSession('claude_old')).toMatchObject({
      state: 'closed',
      closedAt: clock - 13 * HOUR + 1,
      lastActivityAt: clock - 13 * HOUR + 1
    })
    noteOld(clock)
    expect(db.getSession('claude_old')?.closedAt).toBeNull()
    db.recordJournal([report('claude_old', clock, 'Refunds verified')])
    expect(await service.mayClose('claude_old', 'cleanup')).toEqual({ ok: true })
    expect(rows(HQ_JOURNAL_KIND.sessionClose)).toHaveLength(2)
  })

  it('asks its caller again after the journal synced, and notes no close when the chat stays', async () => {
    noteOld(clock)
    const ask = (stays: boolean) => service.mayClose('claude_old', 'handoff', async () => stays)
    expect(await ask(true)).toMatchObject({ ok: false })
    expect(rows(HQ_JOURNAL_KIND.sessionClose)).toEqual([])
    expect(await ask(false)).toEqual({ ok: true })
    expect(rows(HQ_JOURNAL_KIND.sessionClose)).toHaveLength(1)
  })

  it('keeps a chat whose subagents still run, for a cleanup and a handoff alike (HX T1)', async () => {
    noteOld(clock - 13 * HOUR)
    db.recordJournal([report('claude_old', clock - 13 * HOUR, 'Refund cap merged')])
    live = []
    held = '2 subagents still running'
    for (const reason of ['cleanup', 'handoff'] as const) {
      expect(await service.mayClose('claude_old', reason)).toEqual({
        ok: false,
        why: '2 subagents still running'
      })
    }
    expect(rows(HQ_JOURNAL_KIND.sessionClose)).toEqual([])
    held = null
    expect(await service.mayClose('claude_old', 'cleanup')).toEqual({ ok: true })
  })

  // Custom build (hq-lead-handover, T2): the old Lead of a plan closes itself.
  describe('the old Lead after a change of Lead (T2)', () => {
    const oldLead = () =>
      chat({ sessionId: 'claude_lead1', address: 'chat/lead-plan', role: 'lead', name: 'LEAD 1' })
    const newLead = (over: Partial<HqLiveSession> = {}) =>
      chat({
        sessionId: 'claude_lead2',
        address: 'acme-api/lead-plan-2',
        role: 'lead',
        name: 'LEAD 2',
        midTurn: true,
        state: 'working',
        ...over
      })
    beforeEach(() => {
      mode = 'off'
      auto = true
      journalOn = true
      live = [oldLead(), newLead()]
      planLines = [
        {
          file: 'plan.md',
          current: ['acme-api/lead-plan-2', 'claude_lead2'],
          was: [],
          text: 'Handover: Lead 1 = chat/lead-plan'
        }
      ]
      launchParents = { claude_lead2: 'claude_lead1' }
    })

    it('moves the old Lead’s chats at once and closes it after the grace', async () => {
      const first = await service.sweep({ run: true })
      expect(first.actions).toContainEqual(
        expect.objectContaining({ kind: 'lead-handover', from: 'claude_lead1', to: 'claude_lead2' })
      )
      expect(reassigns).toEqual([{ from: 'claude_lead1', to: 'claude_lead2' }])
      expect(detaches).toEqual(['claude_lead1'])
      expect(closed).toEqual([])
      clock += MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      clock += 2 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual(['claude_lead1'])
      expect(reassigns).toHaveLength(1)
    })

    it('waits while the old Lead is mid-turn or on the owner’s screen', async () => {
      live = [oldLead(), newLead()].map((s) =>
        s.sessionId === 'claude_lead1' ? { ...s, midTurn: true, state: 'working' as const } : s
      )
      await service.sweep({ run: true })
      clock += 3 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      live = [{ ...oldLead(), onScreen: true }, newLead()]
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      live = [oldLead(), newLead()]
      await service.sweep({ run: true })
      expect(closed).toEqual(['claude_lead1'])
    })

    it('stays open while a message waits in it, and while the turn that took it runs', async () => {
      await service.sweep({ run: true })
      queueHold = 'undelivered: 1 in its queue'
      clock += 20 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      queueHold = null
      live = [{ ...oldLead(), midTurn: true, state: 'working' }, newLead()]
      clock += 60 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      live = [oldLead(), newLead()]
      await service.sweep({ run: true })
      expect(closed).toEqual(['claude_lead1'])
    })

    it('stays open when the owner pins it after the sweep listed the chats', async () => {
      await service.sweep({ run: true })
      clock += 3 * MIN
      duringSweep = () => (live = [{ ...oldLead(), pinned: true }, newLead()])
      await service.sweep({ run: true })
      expect(closed).toEqual([])
    })

    it('leaves a Lead the plan still names, and one nobody took over from', async () => {
      planLines = [
        { file: 'plan.md', current: ['acme-api/lead-plan-2'], was: [] },
        { file: 'other.md', current: ['chat/lead-plan'], was: [] }
      ]
      await service.sweep({ run: true })
      clock += 5 * MIN
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
      expect(closed).toEqual([])
      planLines = [{ file: 'plan.md', current: ['acme-api/lead-plan-2'], was: [] }]
      launchParents = {}
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
      // Why: a Lead that launched another Lead for its own plan is not handing over.
      launchParents = { claude_lead2: 'claude_lead1' }
      planLines = [
        { file: 'plan.md', current: ['acme-api/lead-plan-2'], was: [], text: 'no old Lead here' }
      ]
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
    })

    it('takes the plan’s «was» as the old Lead without a launch link', async () => {
      launchParents = {}
      planLines = [{ file: 'plan.md', current: ['acme-api/lead-plan-2'], was: ['chat/lead-plan'] }]
      await service.sweep({ run: true })
      expect(reassigns).toHaveLength(1)
    })

    it('does not close a Lead when its chats could not move; tries again', async () => {
      reassignFails = true
      await service.sweep({ run: true })
      clock += 5 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      reassignFails = false
      await service.sweep({ run: true })
      expect(reassigns).toHaveLength(1)
      clock += 3 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual(['claude_lead1'])
    })

    it('after a context handoff on the same thread, only closes the old chat', async () => {
      live = [{ ...oldLead(), handedOffTo: 'claude_lead2' }, newLead({ address: 'chat/lead-plan' })]
      planLines = []
      await service.sweep({ run: true })
      clock += 3 * MIN
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
      expect(closed).toEqual(['claude_lead1'])
    })

    it('never closes a chat whose successor is closed or not a Lead', async () => {
      live = [oldLead(), newLead({ tabOpen: false, state: 'closed' })]
      await service.sweep({ run: true })
      live = [oldLead(), newLead({ role: 'worker' })]
      await service.sweep({ run: true })
      clock += 5 * MIN
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
      expect(closed).toEqual([])
    })

    it('with the switch off and the dispatcher off, only lists it; in report mode carries it out', async () => {
      auto = false
      const listed = await service.sweep({ run: true })
      expect(listed.actions.some((a) => a.kind === 'lead-handover')).toBe(true)
      expect(reassigns).toEqual([])
      // Custom build (hq-handoff-once, owner 27.11): a note in the plan left two Leads on one plan.
      mode = 'report'
      await service.sweep({ run: true })
      await service.sweep({ run: true })
      expect(reassigns).toEqual([{ from: 'claude_lead1', to: 'claude_lead2' }])
    })

    // Custom build (hq-handoff-once, owner 27.11): the old Lead kept working beside the new one.
    it('tells a working old Lead to stop once, quietly moves its chats, and closes it once its turn ends', async () => {
      const busy = () => ({ ...oldLead(), midTurn: true, state: 'working' as const })
      live = [busy(), newLead()]
      await service.sweep({ run: true })
      expect(quiet).toEqual([true, true])
      const stops = delivered.filter((d) => d.sessionId === 'claude_lead1')
      expect(stops).toHaveLength(1)
      expect(stops[0].prompt).toContain('no longer the Lead')
      expect(stops[0].prompt).toContain('acme-api/lead-plan-2')
      clock += 5 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      expect(delivered.filter((d) => d.sessionId === 'claude_lead1')).toHaveLength(1)
      clock += 60 * MIN
      await service.sweep({ run: true })
      expect(closed).toEqual([])
      live = [oldLead(), newLead()]
      await service.sweep({ run: true })
      expect(closed).toEqual(['claude_lead1'])
    })

    // `midTurn` with a finished state: the states could not be read (T2f).
    it.each([false, true])('does not wake an old Lead whose turn has ended', async (midTurn) => {
      live = [{ ...oldLead(), midTurn }, newLead()]
      await service.sweep({ run: true })
      expect(delivered.filter((d) => d.sessionId === 'claude_lead1')).toEqual([])
    })

    it('does nothing with the journal off, and when the plans cannot be read', async () => {
      journalOn = false
      await service.sweep({ run: true })
      clock += 5 * MIN
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
      expect(closed).toEqual([])
      journalOn = true
      planLines = []
      await service.sweep({ run: true })
      expect(reassigns).toEqual([])
    })

    it('moves the chats when a handoff lands on another address', async () => {
      live = [{ ...oldLead(), handedOffTo: 'claude_lead2' }, newLead()]
      planLines = []
      await service.sweep({ run: true })
      expect(reassigns).toEqual([{ from: 'claude_lead1', to: 'claude_lead2' }])
    })
  })
})
