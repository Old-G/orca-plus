import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { HqCallerScope } from './hq-journal-rooms'
import { createHqThreads, type HqThreads, type HqThreadsDeps } from './hq-journal-threads'

let db: PulseDb
let threads: HqThreads
let clock: number
let open: Set<string>
let delivered: { sessionId: string; prompt: string }[]
let reopened: string[]
let deps: HqThreadsDeps

const SCOPES: Record<string, HqCallerScope> = {
  claude_hq: { kind: 'overview', sessionId: 'claude_hq', worktreeId: null },
  claude_api: {
    kind: 'room',
    room: 'acme',
    project: 'acme-api',
    sessionId: 'claude_api',
    worktreeId: 'r-api::/w/api'
  },
  claude_web: {
    kind: 'room',
    room: 'acme',
    project: 'acme-web',
    sessionId: 'claude_web',
    worktreeId: 'r-web::/w/web'
  },
  claude_api2: {
    kind: 'room',
    room: 'acme',
    project: 'acme-api',
    sessionId: 'claude_api2',
    worktreeId: 'r-api::/w/api'
  },
  claude_w: {
    kind: 'room',
    room: 'acme',
    project: 'acme-api',
    sessionId: 'claude_w',
    worktreeId: 'r-api::/w/api'
  },
  claude_kite: {
    kind: 'room',
    room: 'hobby',
    project: 'kite',
    sessionId: 'claude_kite',
    worktreeId: 'r-kite::/w/kite'
  }
}

beforeEach(() => {
  db = new PulseDb(':memory:')
  clock = 1_000_000
  open = new Set(['claude_api', 'claude_kite'])
  delivered = []
  reopened = []
  deps = {
    enabled: () => true,
    scope: async (caller) =>
      SCOPES[caller.sessionId ?? ''] ??
      (caller.worktreeId
        ? {
            kind: 'room',
            room: 'acme',
            project: 'acme-api',
            sessionId: null,
            worktreeId: caller.worktreeId
          }
        : { kind: 'overview', sessionId: null, worktreeId: null }),
    pulse: {
      record: (inputs) => db.recordJournal(inputs),
      list: (query) => db.listJournal(query),
      getSession: (id) => db.getSession(id),
      noteSessions: (inputs) => db.noteSessions(inputs),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
      getEntry: (id) => db.getJournalEntry(id),
      listPeople: () => db.listPeople(),
      upsertPerson: (input) => db.upsertPerson(input),
      linkChat: (input) => db.chats.link(input),
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input)
    },
    sessionName: (id) =>
      (
        {
          claude_api: 'Refund limits',
          claude_api2: 'Refund limits',
          claude_w: 'W · Payouts report. От лида',
          claude_web: 'Checkout page'
        } as Record<string, string>
      )[id] ?? null,
    sessionWorkspace: () => null,
    deliver: async (sessionId, prompt) => {
      if (!open.has(sessionId)) {
        return false
      }
      delivered.push({ sessionId, prompt })
      return true
    },
    reopen: (sessionId) => {
      reopened.push(sessionId)
      open.add(sessionId)
      return true
    },
    wait: async () => {},
    now: () => (clock += 1_000)
  }
  threads = createHqThreads(deps)
})

afterEach(() => db.close())

describe('HQ+ threads', () => {
  it('names the thread on the first report and closes an open question with the next', async () => {
    const asked = await threads.report(
      { sessionId: 'claude_api' },
      {
        done: 'Limits read from the API',
        ask: 'Cap per order or per day?',
        options: ['order', 'day']
      }
    )
    expect(asked.address).toBe('acme-api/refund-limits')
    expect(asked.entry).toMatchObject({ needs: 'owner:decide', status: 'open', workspace: 'acme' })
    expect(asked.entry.body).toContain('options: order | day')

    const next = await threads.report(
      { sessionId: 'claude_api' },
      { done: 'Cap per order applied', blockedBy: 'Ann' }
    )
    expect(next.address).toBe(asked.address)
    expect(next.entry.needs).toMatch(/^person:/)
    expect(db.getJournalEntry(asked.entry.id)?.status).toBe('done')
    expect(db.getSession('claude_api')).toMatchObject({ address: asked.address, state: 'waiting' })
  })

  it('lets a chat continue another thread with a quote, bringing a closed chat back', async () => {
    const api = await threads.report({ sessionId: 'claude_api' }, { done: 'API ready' })
    const web = await threads.report(
      { sessionId: 'claude_web' },
      { done: 'Checkout waits for the API', ask: 'Is the API ready?' }
    )
    const sent = await threads.send(
      { sessionId: 'claude_api' },
      { address: web.address, text: 'Yes, deployed — go on.', replyTo: web.entry.id }
    )
    expect(sent.reopened).toBe(true)
    expect(reopened).toEqual(['claude_web'])
    expect(delivered[0]?.prompt).toContain(`from thread ${api.address}`)
    expect(delivered[0]?.prompt).toContain(
      'in reply to «Checkout waits for the API — Is the API ready?»'
    )

    const thread = await threads.thread({ sessionId: 'claude_web' })
    expect(thread.entries.map((entry) => [entry.kind, entry.replyTo])).toEqual([
      ['chat.report', null],
      ['chat.message', web.entry.id]
    ])
  })

  it("signs an HQ chat's message as the HQ chat, so it never reads as the owner's", async () => {
    const web = await threads.report({ sessionId: 'claude_web' }, { done: 'Checkout fixed' })
    const fromChat = await threads.send(
      { sessionId: 'claude_hq' },
      { address: web.address, text: 'Add a line.' }
    )
    const fromOwner = await threads.send({}, { address: web.address, text: 'Thanks.' })
    expect(fromChat.entry.title).toBe('From HQ chat: Add a line.')
    expect(fromOwner.entry.title).toBe('From HQ+: Thanks.')
  })

  it('makes the chat that hands work its parent in «By work»; the owner typing in HQ+ makes none', async () => {
    const web = await threads.report({ sessionId: 'claude_web' }, { done: 'Checkout fixed' })
    const api = await threads.report({ sessionId: 'claude_api' }, { done: 'Limits read' })
    await threads.send({}, { address: api.address, text: 'Thanks.' })
    expect(db.chats.list().links).toEqual([])

    await threads.send({ sessionId: 'claude_hq' }, { address: web.address, text: 'Add a line.' })
    // Why: the first fact wins, and the parent answering back makes no loop.
    await threads.send({ sessionId: 'claude_api' }, { address: web.address, text: 'Ready.' })
    open.add('claude_hq')
    await threads.send({ sessionId: 'claude_web' }, { address: 'claude_hq', text: 'Done.' })
    expect(db.chats.list().links).toEqual([
      expect.objectContaining({
        sessionId: 'claude_web',
        parentSessionId: 'claude_hq',
        via: 'send'
      })
    ])
  })

  it("settles the owner's question when the owner answers it, not when another chat does", async () => {
    const web = await threads.report(
      { sessionId: 'claude_web' },
      { done: 'Checkout waits for the API', ask: 'Ship behind a flag?' }
    )
    await threads.send(
      { sessionId: 'claude_api' },
      { address: web.address, text: 'API side is ready.', replyTo: web.entry.id }
    )
    expect(db.getJournalEntry(web.entry.id)?.status).toBe('open')

    await threads.send({}, { address: web.address, text: 'Yes, flag it.', replyTo: web.entry.id })
    expect(db.getJournalEntry(web.entry.id)?.status).toBe('done')
    expect(db.listJournal({ needs: 'owner', status: 'open' })).toEqual([])
  })

  it("lets a background job, and no chat of another room, read the job's thread", async () => {
    db.recordJournal([
      {
        workspace: 'hobby',
        kind: 'job.report',
        project: 'kite',
        address: 'job/scout',
        sessionId: null,
        personId: null,
        at: 5,
        title: 'scout: ship?',
        body: null,
        needs: 'owner:decide',
        status: 'open',
        replyTo: null,
        refKind: 'job',
        refId: 'scout',
        source: 'job:scout',
        dedupeKey: 'job:scout:1'
      }
    ])
    expect((await threads.thread({}, 'job/scout')).entries).toHaveLength(1)
    await expect(threads.thread({ sessionId: 'claude_api' }, 'job/scout')).rejects.toThrow(
      /No thread/
    )
    await expect(threads.thread({ worktreeId: 'r-api::/w/api' }, 'job/scout')).rejects.toThrow(
      /No thread/
    )
  })

  it("writes to another room's chat, signed with its room, but reads only its own room", async () => {
    const kite = await threads.report({ sessionId: 'claude_kite' }, { done: 'Palette moved' })
    const api = await threads.report({ sessionId: 'claude_api' }, { done: 'API ready' })
    const sent = await threads.send(
      { sessionId: 'claude_api' },
      { address: kite.address, text: 'hi', replyTo: kite.entry.id }
    )
    expect(sent.sessionId).toBe('claude_kite')
    expect(sent.entry).toMatchObject({ workspace: 'hobby', address: kite.address })
    expect(delivered[0]?.prompt).toContain(`from thread ${api.address} (room acme), in reply to`)
    await expect(threads.thread({ sessionId: 'claude_api' }, kite.address)).rejects.toThrow(
      /No thread/
    )
  })

  it('reaches a chat with no address yet by its session id, and the chat keeps that address', async () => {
    // Why: a chat in one long first turn has not reported, so the journal knows no thread for it.
    const sent = await threads.send(
      { sessionId: 'claude_kite' },
      { address: 'claude_api', text: 'Take the refunds brief.' }
    )
    expect(sent.sessionId).toBe('claude_api')
    expect(sent.entry).toMatchObject({
      workspace: 'acme',
      project: 'acme-api',
      address: 'acme-api/refund-limits'
    })
    expect(delivered.map((one) => one.sessionId)).toEqual(['claude_api'])
    expect(db.getSession('claude_api')).toMatchObject({ address: 'acme-api/refund-limits' })
    const first = await threads.report({ sessionId: 'claude_api' }, { done: 'Brief read' })
    expect(first.address).toBe('acme-api/refund-limits')

    await expect(
      threads.send({ sessionId: 'claude_kite' }, { address: 'claude_nowhere', text: 'hi' })
    ).rejects.toThrow(/No open chat claude_nowhere/)
    await expect(
      threads.send({ sessionId: 'claude_kite' }, { address: 'acme/none', text: 'hi' })
    ).rejects.toThrow(/orca hq sessions --json/)
  })

  it('moves one unanswered question with the thread and retires the old reply target', async () => {
    const api = await threads.report(
      { sessionId: 'claude_api' },
      { done: 'Half done', ask: 'Ship it?', options: ['yes', 'no'] }
    )
    expect(api.entry.status).toBe('open')
    threads.handoff('claude_api', 'claude_api_2')
    expect(db.getJournalEntry(api.entry.id)?.status).toBe('done')
    threads.handoff('claude_api', 'claude_api_2')
    const pending = db.listJournal({
      sessionId: 'claude_api_2',
      kind: 'chat.report',
      status: 'open'
    })
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({
      needs: 'owner:decide',
      replyTo: api.entry.id,
      body: 'Done: Half done\nQuestion: Ship it? (options: yes | no)'
    })
    await expect(
      threads.send({}, { address: 'claude_api', text: 'No', replyTo: api.entry.id })
    ).rejects.toThrow()

    expect(db.getSession('claude_api_2')).toMatchObject({
      address: api.address,
      parentSessionId: 'claude_api'
    })
    expect(db.listJournal({ address: api.address }).map((entry) => entry.kind)).toContain(
      'session.handoff'
    )
  })
})

describe('HQ+ threads: settling a handed row', () => {
  it('closes a finding with its commit, once, and only in its room', async () => {
    db.recordJournal([
      {
        workspace: 'acme',
        kind: 'review.finding',
        project: 'acme-api',
        address: 'acme-api/codex-fix-2026-10-24',
        sessionId: null,
        personId: null,
        title: '[P1] Refund cap ignores partial refunds',
        needs: 'agent:new',
        replyTo: null,
        refKind: 'file',
        refId: 'updates/codex-review-2026-10-24T18-50.md',
        source: 'codex-review',
        dedupeKey: 'review.finding:x:1'
      }
    ])
    const [finding] = db.listJournal({ kind: 'review.finding' })
    await expect(
      threads.settle({ sessionId: 'claude_kite' }, { id: finding.id, status: 'done' })
    ).rejects.toThrow('in this chat')
    await expect(
      threads.settle({ sessionId: 'claude_api' }, { id: finding.id, status: 'dropped' })
    ).rejects.toThrow('--why')
    const settled = await threads.settle(
      { sessionId: 'claude_api' },
      { id: finding.id, status: 'done', commit: '5a5a5a5a5a' }
    )
    expect(settled).toEqual({ settled: true, entryId: finding.id, status: 'done' })
    expect(db.getJournalEntry(finding.id)?.status).toBe('done')
    const [verdict] = db.listJournal({ kind: 'entry.settled' })
    expect(verdict).toMatchObject({
      replyTo: finding.id,
      address: 'acme-api/codex-fix-2026-10-24',
      links: [{ kind: 'commit', id: '5a5a5a5a5a' }]
    })
    expect(
      (await threads.settle({ sessionId: 'claude_api' }, { id: finding.id, status: 'done' }))
        .settled
    ).toBe(false)
  })

  it('closes a minor finding «Fix now» handed to a chat, though its source noted it done', async () => {
    db.recordJournal([
      {
        workspace: 'acme',
        kind: 'review.finding',
        project: 'acme-api',
        address: 'acme-api/codex-fix-2026-10-24',
        sessionId: null,
        personId: null,
        title: '[P2] Log line repeats the amount',
        needs: 'nobody',
        status: 'done',
        replyTo: null,
        refKind: 'file',
        refId: 'updates/codex-review-2026-10-24T18-50.md',
        source: 'codex-review',
        dedupeKey: 'review.finding:x:2'
      }
    ])
    const [finding] = db.listJournal({ kind: 'review.finding' })
    const settled = await threads.settle(
      { sessionId: 'claude_api' },
      { id: finding.id, status: 'dropped', why: 'Intended: the amount is logged twice on purpose' }
    )
    expect(settled.settled).toBe(true)
    expect(db.listJournal({ kind: 'entry.settled' })).toMatchObject([{ replyTo: finding.id }])
    expect(
      (await threads.settle({ sessionId: 'claude_api' }, { id: finding.id, status: 'done' }))
        .settled
    ).toBe(false)
  })
})

describe('HQ+ threads: chat addresses and roles (hq-chat-roles)', () => {
  it('gives a second chat with the same name its own address, and a send reaches that chat', async () => {
    open.add('claude_api2')
    const first = await threads.report({ sessionId: 'claude_api' }, { done: 'Read the limits' })
    const second = await threads.report({ sessionId: 'claude_api2' }, { done: 'Read them too' })
    expect(first.address).toBe('acme-api/refund-limits')
    expect(second.address).toBe('acme-api/refund-limits-2')

    await threads.send(
      { sessionId: 'claude_kite' },
      { address: second.address, text: 'Which cap?' }
    )
    await threads.send({ sessionId: 'claude_kite' }, { address: first.address, text: 'And yours?' })
    expect(delivered.map((message) => message.sessionId)).toEqual(['claude_api2', 'claude_api'])
  })

  it("names a role chat's thread by its role and task", async () => {
    db.chats.setRole({ sessionId: 'claude_w', role: 'worker', at: 1 })
    const report = await threads.report({ sessionId: 'claude_w' }, { done: 'Started' })
    expect(report.address).toBe('acme-api/w-payouts-report')
  })

  it('carries the role on to the chat that goes on after a handoff', async () => {
    db.chats.setRole({ sessionId: 'claude_api', role: 'lead', at: 1 })
    await threads.report({ sessionId: 'claude_api' }, { done: 'Plan written' })
    threads.handoff('claude_api', 'claude_api_2')
    expect(db.chats.roleOf('claude_api_2')).toBe('lead')
  })
})

describe('HQ+ threads: a send reaches an open chat (chat-send-live, A2)', () => {
  const at = (sessionId: string, address: string, project = 'acme-api'): void => {
    db.noteSessions([
      {
        sessionId,
        address,
        agent: 'claude',
        worktreeId: 'r-api::/w/api',
        workspace: 'acme',
        project,
        state: 'working',
        contextPct: null,
        parentSessionId: null,
        taskRef: null,
        at: (clock += 1_000)
      }
    ])
  }
  const live = (): HqThreads => createHqThreads({ ...deps, openTabs: () => open })

  it('refuses a closed chat with the open chats of its project, and brings it back on revive', async () => {
    at('claude_api', 'acme-api/refund-limits')
    at('claude_web', 'acme-api/payouts')
    const refused = live().send(
      { sessionId: 'claude_kite' },
      { address: 'acme-api/payouts', text: 'Stop.', onClosed: 'refuse' }
    )
    await expect(refused).rejects.toThrow(
      'The chat on acme-api/payouts (claude_w) is closed. Not sent. Open chats of acme-api: acme-api/refund-limits (claude_api).'
    )
    await expect(refused).rejects.toThrow('orca chat send acme-api/payouts --revive')
    await expect(
      live().send(
        { sessionId: 'claude_kite' },
        { address: 'claude_web', text: 'Stop.', onClosed: 'refuse' }
      )
    ).rejects.toThrow(/The chat on acme-api\/payouts .* is closed/)
    expect(reopened).toEqual([])
    expect(delivered).toEqual([])

    const revived = await live().send(
      { sessionId: 'claude_kite' },
      { address: 'acme-api/payouts', text: 'Go on.', onClosed: 'revive' }
    )
    expect(revived.reopened).toBe(true)
    expect(reopened).toEqual(['claude_web'])
  })

  it('brings a closed Lead back without --revive: a report to it never bounces (HX T1)', async () => {
    at('claude_web', 'acme-api/lead-payouts')
    db.chats.setRole({ sessionId: 'claude_web', role: 'lead', at: 1 })
    const byAddress = await live().send(
      { sessionId: 'claude_kite' },
      { address: 'acme-api/lead-payouts', text: 'DONE', onClosed: 'refuse' }
    )
    expect(byAddress).toMatchObject({ sessionId: 'claude_web', reopened: true })
    expect(reopened).toEqual(['claude_web'])
    expect(delivered.map((d) => d.sessionId)).toEqual(['claude_web'])
  })

  it('takes the one open chat of an address over a newer closed one', async () => {
    at('claude_api', 'acme-api/refund-limits')
    at('claude_old', 'acme-api/refund-limits')
    for (const onClosed of ['refuse', 'revive'] as const) {
      const sent = await live().send(
        { sessionId: 'claude_kite' },
        { address: 'acme-api/refund-limits', text: 'Status?', onClosed }
      )
      expect(sent).toMatchObject({ sessionId: 'claude_api', reopened: false })
    }
    expect(reopened).toEqual([])
  })

  it('refuses an address with two open chats unless it is named by sessionId', async () => {
    at('claude_api', 'acme-api/refund-limits')
    at('claude_kite', 'acme-api/refund-limits')
    await expect(
      live().send(
        { sessionId: 'claude_web' },
        { address: 'acme-api/refund-limits', text: 'Stop.', onClosed: 'refuse' }
      )
    ).rejects.toThrow(
      /2 chats are open on acme-api\/refund-limits: claude_kite \(working\), claude_api \(working\)\. Not sent: send to one by its sessionId/
    )
    expect(delivered).toEqual([])
    const sent = await live().send(
      { sessionId: 'claude_web' },
      { address: 'claude_api', text: 'Stop.', onClosed: 'refuse' }
    )
    expect(sent.sessionId).toBe('claude_api')
    await expect(
      live().send(
        { sessionId: 'claude_web' },
        { address: 'claude_nowhere', text: 'Stop.', onClosed: 'refuse' }
      )
    ).rejects.toThrow(/No open chat claude_nowhere; `orca hq sessions --json`/)
  })

  it('sends as before when the open tabs cannot be read, but brings back nothing without revive', async () => {
    at('claude_api', 'acme-api/refund-limits')
    at('claude_web', 'acme-api/payouts')
    const unknown = createHqThreads({ ...deps, openTabs: () => null })
    const sent = await unknown.send(
      { sessionId: 'claude_kite' },
      { address: 'acme-api/refund-limits', text: 'Go on.', onClosed: 'refuse' }
    )
    expect(sent.sessionId).toBe('claude_api')
    await expect(
      unknown.send(
        { sessionId: 'claude_kite' },
        { address: 'acme-api/payouts', text: 'Go on.', onClosed: 'refuse' }
      )
    ).rejects.toThrow(
      'The chat on acme-api/payouts did not take the message: it is closed or still starting. Not sent.'
    )
    expect(reopened).toEqual([])
  })
})

describe('HQ+ threads: `orca chat send lead` (hq-lead-of, A1)', () => {
  it("sends to the Lead of the sender's plan", async () => {
    const asks: unknown[] = []
    const withLead = createHqThreads({
      ...deps,
      leadOf: async (ask) => {
        asks.push(ask)
        return { plan: 'refunds.md', address: null, sessionId: 'claude_api', open: true }
      }
    })
    const sent = await withLead.send(
      { sessionId: 'claude_kite' },
      { address: 'Lead', text: 'DONE · T1' }
    )
    expect(sent.sessionId).toBe('claude_api')
    expect(asks).toEqual([{ sessionId: 'claude_kite' }])
    expect(delivered.map((one) => one.sessionId)).toEqual(['claude_api'])
    await expect(withLead.lead({ sessionId: 'claude_kite' }, 'refunds')).resolves.toMatchObject({
      sessionId: 'claude_api'
    })
    expect(asks.at(-1)).toEqual({ sessionId: 'claude_kite', plan: 'refunds' })
    await expect(
      threads.send({ sessionId: 'claude_kite' }, { address: 'lead', text: 'DONE' })
    ).rejects.toThrow(/send to its sessionId/)
  })

  it('finds the person a blockedBy name points at by an HQ alias, without a second row', async () => {
    const zhenya = db.upsertPerson({ name: 'Zed Park' })
    deps.pulse.listPeople = () => db.listPeople().map((p) => ({ ...p, aliases: ['Zed Parker'] }))
    threads = createHqThreads(deps)
    const next = await threads.report(
      { sessionId: 'claude_api' },
      { done: 'Cap applied', blockedBy: 'zed parker' }
    )
    expect(next.entry.needs).toBe(`person:${zhenya.id}`)
    expect(db.listPeople()).toHaveLength(1)
  })
})

it('delivers a Board decision once to its asking session even when a later chat reused its address', async () => {
  const ask = await threads.report({ sessionId: 'claude_api' }, { done: 'Check', ask: 'Release?' })
  const original = db.getSession('claude_api')!
  db.noteSessions([{ ...original, sessionId: 'other', at: clock + 1 }])
  open.add('other')
  const message = { address: ask.address, replyTo: ask.entry.id, text: 'Approved scope' }
  const both = await Promise.allSettled([threads.send({}, message), threads.send({}, message)])
  expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  await expect(threads.send({}, message)).rejects.toThrow()
  expect(delivered.map((d) => d.sessionId)).toEqual(['claude_api'])
  expect(db.getJournalEntry(ask.entry.id)?.status).toBe('done')
})

it('refuses an unqualified revive when two live sessions share the address', async () => {
  const { address } = await threads.report({ sessionId: 'claude_api' }, { done: 'Ready' })
  db.noteSessions([{ ...db.getSession('claude_api')!, sessionId: 'other', at: clock + 1 }])
  open.add('other')
  const board = createHqThreads({ ...deps, openTabs: () => open })
  await expect(board.send({}, { address, text: 'Stop', onClosed: 'revive' })).rejects.toThrow(
    /2 chats are open/
  )
  expect(delivered).toEqual([])
})

it('does not send a stale answer after a different report closes its question during reopen', async () => {
  const ask = await threads.report({ sessionId: 'claude_web' }, { done: 'Check', ask: 'Release?' })
  const board = createHqThreads({
    ...deps,
    wait: async () => {
      await threads.report({ sessionId: 'claude_web' }, { done: 'Already released' })
    }
  })
  await expect(
    board.send({}, { address: ask.address, replyTo: ask.entry.id, text: 'Yes' })
  ).rejects.toThrow()
  expect(delivered).toEqual([])
})

it('refuses a Board answer when the original session changes workspaces during restore', async () => {
  const ask = await threads.report(
    { sessionId: 'claude_web' },
    { done: 'Candidate', ask: 'Continue?' }
  )
  let nativeWorkspace = 'r-web::/w/web'
  const board = createHqThreads({
    ...deps,
    sessionWorkspace: () => nativeWorkspace,
    wait: async () => {
      nativeWorkspace = 'folder:another'
    }
  })
  await expect(
    board.send({}, { address: ask.address, replyTo: ask.entry.id, text: 'Use this version' })
  ).rejects.toThrow()
  expect(delivered).toEqual([])
  expect(db.getJournalEntry(ask.entry.id)?.status).toBe('open')
})
