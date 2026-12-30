import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readOutgoingSentContext } from '../../../../shared/outgoing-approval/outgoing-sent-context'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { PulseDb } from '../../../orca-plus/pulse/pulse-db'
import { RuntimePulseCommands } from '../../runtime-pulse-commands'
import { RpcDispatcher } from '../dispatcher'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import { HQ_FEED_METHOD } from './hq-feed-method'
import { PULSE_METHODS } from './pulse'
import { noClientBrowserPages } from '../testing/no-client-browser-pages.test-fixtures'

const open: PulseDb[] = []

function setup() {
  const commands = new RuntimePulseCommands(() => {
    const db = new PulseDb(':memory:')
    open.push(db)
    return db
  })
  const host = {
    parts: {
      events: { subscriptions: { getRegistrationVersion: () => 0 } },
      host: { getRuntimeId: () => 'runtime-test' },
      browser: noClientBrowserPages
    },
    pulseSnapshotOffMain: () => commands.pulseSnapshotOffMain(),
    pulseEvents: (afterSeq?: number, limit?: number) => commands.pulseEvents(afterSeq, limit),
    pulseUpsertPerson: commands.pulseUpsertPerson.bind(commands),
    pulseListPeople: commands.pulseListPeople.bind(commands),
    pulseAddWaiting: commands.pulseAddWaiting.bind(commands),
    pulseCloseWaiting: commands.pulseCloseWaiting.bind(commands),
    pulseListWaitings: commands.pulseListWaitings.bind(commands),
    pulseAddDraft: commands.pulseAddDraft.bind(commands),
    pulseReadDrafts: commands.pulseReadDrafts.bind(commands),
    pulseLogDecision: commands.pulseLogDecision.bind(commands),
    pulseListDecisions: (limit?: number) => commands.pulseListDecisions(limit),
    pulseAddInboxItem: commands.pulseAddInboxItem.bind(commands),
    pulseListInbox: commands.pulseListInbox.bind(commands),
    pulseGetInboxItem: commands.pulseGetInboxItem.bind(commands),
    pulseGetSeenInboxItem: commands.pulseGetSeenInboxItem.bind(commands),
    pulseReadInbox: commands.pulseReadInbox.bind(commands),
    pulseMarkInboxRead: commands.pulseMarkInboxRead.bind(commands),
    pulseMarkSeenInboxDone: commands.pulseMarkSeenInboxDone.bind(commands),
    pulseIntake: commands.pulseIntake.bind(commands)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dispatcher reads only the two ids above and PULSE_METHODS only the pulse* methods listed.
  const runtime = host as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: PULSE_METHODS })
  const call = async (method: string, params?: unknown) => {
    const response = await dispatcher.dispatch({ id: randomUUID(), authToken: '', method, params })
    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`)
    }
    return response.result
  }
  return { call, dispatcher, commands }
}

afterEach(() => {
  for (const db of open.splice(0)) {
    db.close()
  }
})

describe('pulse RPC methods', () => {
  it('records a waiting and shows it in the snapshot and the event feed', async () => {
    const { call } = setup()
    const person = await call('pulse.upsertPerson', { name: 'Ann', slackUserId: 'U1' })
    const waiting = await call('pulse.addWaiting', {
      direction: 'on-them',
      title: 'Contract',
      personId: Reflect.get(Object(person), 'id'),
      source: 'agent'
    })
    const snapshot = await call('pulse.snapshot')
    expect(snapshot).toMatchObject({
      people: [{ name: 'Ann' }],
      waitings: [{ title: 'Contract', status: 'open' }],
      latestSeq: 2
    })
    await call('pulse.closeWaiting', {
      id: Reflect.get(Object(waiting), 'id'),
      status: 'resolved',
      resolution: 'signed'
    })
    const feed = await call('pulse.events', { afterSeq: 2 })
    expect(feed).toMatchObject({ events: [{ kind: 'waiting.resolved' }], latestSeq: 3 })
    expect(await call('pulse.listWaitings', { status: 'open' })).toEqual([])
  })

  it('--wake: a chat this host does not know is an error, a known one becomes the waiting chat', async () => {
    const { commands, dispatcher } = setup()
    const known = { 'chat-1': { location: { workspaceId: 'wt-1' } } } as Record<string, unknown>
    const host = {
      parts: {
        events: { subscriptions: { getRegistrationVersion: () => 0 } },
        browser: noClientBrowserPages,
        host: {
          getRuntimeId: () => 'runtime-test',
          openedAgentSessionRecordStore: () => ({ getRecord: (id: string) => known[id] })
        }
      },
      pulseAddWaiting: commands.pulseAddWaiting.bind(commands),
      pulseGetSession: () => null,
      pulseListSessionsByAddress: () => [],
      pulseLiveSessionOf: (id: string) => id
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the methods above.
    const runtime = host as unknown as OrcaRuntimeService
    const wakeDispatcher = new RpcDispatcher({ runtime, methods: PULSE_METHODS })
    const call = (params: unknown) =>
      wakeDispatcher.dispatch({
        id: randomUUID(),
        authToken: '',
        method: 'pulse.addWaiting',
        params
      })
    const bad = await call({ direction: 'on-them', title: 'x', source: 'agent', wake: 'ghost' })
    expect(bad.ok).toBe(false)
    const good = await call({
      direction: 'on-them',
      title: 'y',
      source: 'agent',
      agentSessionId: 'chat-1',
      wake: 'chat-1'
    })
    expect(good.ok || good.error).toBe(true)
    expect(good.ok && good.result).toMatchObject({ wake: true, agentSessionId: 'chat-1' })
    expect(dispatcher).toBeDefined()
  })

  // Security (S1): --wake named any chat on the host; an answer then resumed or re-started a chat that
  // never asked for it.
  describe('--wake wakes only the chat that records the waiting', () => {
    function wakeCall() {
      const { commands } = setup()
      const known: Record<string, unknown> = {
        'chat-1': { location: { workspaceId: 'wt-1' } },
        'chat-2': { location: { workspaceId: 'wt-2' } },
        'chat-old': { location: { workspaceId: 'wt-1' } },
        'chat-new': { location: { workspaceId: 'wt-1' } }
      }
      const live: Record<string, string> = { 'chat-old': 'chat-new' }
      const host = {
        parts: {
          events: { subscriptions: { getRegistrationVersion: () => 0 } },
          browser: noClientBrowserPages,
          host: {
            getRuntimeId: () => 'runtime-test',
            openedAgentSessionRecordStore: () => ({ getRecord: (id: string) => known[id] })
          }
        },
        pulseAddWaiting: commands.pulseAddWaiting.bind(commands),
        pulseListWaitings: commands.pulseListWaitings.bind(commands),
        pulseGetSession: () => null,
        pulseListSessionsByAddress: (address: string) =>
          address === 'acme/other'
            ? [{ sessionId: 'chat-2' }]
            : address === 'acme/orders'
              ? [{ sessionId: 'chat-old' }]
              : [],
        pulseLiveSessionOf: (id: string) => live[id] ?? id
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the methods above.
      const runtime = host as unknown as OrcaRuntimeService
      const dispatcher = new RpcDispatcher({ runtime, methods: PULSE_METHODS })
      return {
        commands,
        call: (params: Record<string, unknown>) =>
          dispatcher.dispatch({
            id: randomUUID(),
            authToken: '',
            method: 'pulse.addWaiting',
            params: { direction: 'on-them', title: 'q', source: 'agent', ...params }
          })
      }
    }

    it('refuses another chat by session id or by address, and records nothing', async () => {
      const { call, commands } = wakeCall()
      for (const wake of ['chat-2', 'acme/other']) {
        const res = await call({ agentSessionId: 'chat-1', wake })
        expect(res.ok).toBe(false)
        expect(!res.ok && res.error.message).toContain('not this chat')
      }
      expect(commands.pulseListWaitings({ status: 'open' })).toEqual([])
    })

    it('refuses --wake from outside a chat, even for a real chat', async () => {
      const { call } = wakeCall()
      const res = await call({ wake: 'chat-1' })
      expect(res.ok).toBe(false)
      expect(!res.ok && res.error.message).toContain('not this chat')
    })

    it('accepts the same handoff chain: an older chat of the thread naming its live end', async () => {
      const { call } = wakeCall()
      const res = await call({ agentSessionId: 'chat-old', wake: 'acme/orders' })
      expect(res.ok && res.result).toMatchObject({ wake: true, agentSessionId: 'chat-new' })
    })
  })

  it('dedupes drafts and inbox items through the RPC as well', async () => {
    const { call } = setup()
    const draft = { kind: 'message', body: 'Any news?', source: 'agent', fingerprint: 'f1' }
    expect(await call('pulse.addDraft', draft)).toMatchObject({ created: true })
    expect(await call('pulse.addDraft', draft)).toMatchObject({ created: false })
    expect(await call('pulse.listDrafts', { status: 'pending' })).toHaveLength(1)
    const item = { kind: 'limit', title: 'A at 90%', dedupeKey: 'limit:A' }
    const added = await call('pulse.addInboxItem', item)
    expect(await call('pulse.addInboxItem', item)).toMatchObject({ created: false })
    const id = Reflect.get(Object(Reflect.get(Object(added), 'record')), 'id')
    await call('pulse.markInboxDone', { id, action: 'switch' })
    expect(await call('pulse.listInbox')).toEqual([])
  })

  it('logs and lists decisions', async () => {
    const { call } = setup()
    await call('pulse.logDecision', { title: 'Ship Monday', source: 'agent' })
    expect(await call('pulse.listDecisions', { limit: 5 })).toMatchObject([
      { kind: 'decision', title: 'Ship Monday' }
    ])
  })

  it('decisions list no words of an answer the asking chat did not get', async () => {
    const { call, commands } = setup()
    const answer = (permissionDelivery: 'pending' | 'failed' | 'delivered') => {
      const words = `Only after payroll, ${permissionDelivery}`
      const { id } = commands.pulseLogDecision({ title: permissionDelivery, source: 'owner' })
      open[0].setDecisionContextNotified(id, {
        ...readOutgoingSentContext({ chatName: 'Payouts' })!,
        permissionDelivery,
        permissionText: `Approved. ${words}`,
        permissionNote: words
      })
    }
    answer('pending')
    answer('failed')
    answer('delivered')
    for (const method of ['pulse.listDecisions', 'pulse.snapshot', 'pulse.events']) {
      const seen = JSON.stringify(await call(method, method === 'pulse.snapshot' ? undefined : {}))
      expect(seen).not.toMatch(/payroll, (?:pending|failed)/)
      expect(seen).toContain('Only after payroll, delivered')
      expect(seen).toContain('"permissionDelivery":"failed"')
    }
    expect(JSON.stringify(commands.pulseListDecisions(5))).toContain('Only after payroll, failed')
  })

  it('the owner’s feed, with words no chat was given, answers a person and no agent', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `setup` serves another method list; the feed's own reads are the ones below.
    const runtime = {
      parts: {
        events: { subscriptions: { getRegistrationVersion: () => 0 } },
        browser: noClientBrowserPages,
        host: {
          getRuntimeId: () => 'runtime-test',
          requireStore: () => ({ getSettings: () => ({}) })
        }
      },
      pulseListJournal: () => [],
      pulseReadInbox: async () => [],
      pulseListLedgerFeed: () => null,
      pulseListSessionsByAddress: () => [],
      pulseChats: () => ({ handoffsBehind: () => [] })
    } as unknown as OrcaRuntimeService
    const feed = new RpcDispatcher({ runtime, methods: [HQ_FEED_METHOD] })
    const ask = (caller: RpcCallerIdentity) =>
      feed.dispatch({ id: randomUUID(), authToken: '', method: 'hq.feed', params: {} }, { caller })
    for (const agent of [
      { kind: 'local-cli' },
      { kind: 'paired-device', deviceId: 'd1', agent: true }
    ] as const) {
      expect(await ask(agent)).toMatchObject({ ok: false })
    }
    for (const person of [
      { kind: 'desktop' },
      { kind: 'paired-device', deviceId: 'd1' }
    ] as const) {
      const answer = await ask(person)
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true })
    }
  })

  it('the event feed names a journal row, not its words: a room reads those', async () => {
    const { call } = setup()
    await call('pulse.logDecision', { title: 'Ship Monday', source: 'agent' })
    open[0].recordJournal([
      {
        workspace: 'acme',
        kind: 'chat.message',
        project: null,
        address: null,
        sessionId: null,
        personId: null,
        title: 'From HQ+: Only after payroll',
        body: 'Only after payroll',
        needs: 'owner:reply',
        status: 'open',
        replyTo: null,
        refKind: null,
        refId: null,
        source: 'phone-unsent',
        dedupeKey: 'phone-unsent:op-1'
      }
    ])
    const feed = await call('pulse.events', {})
    expect(JSON.stringify(feed)).not.toContain('Only after payroll')
    expect(feed).toMatchObject({
      events: expect.arrayContaining([
        expect.objectContaining({
          kind: 'journal.added',
          payload: expect.objectContaining({ workspace: 'acme', source: 'phone-unsent' })
        })
      ])
    })
  })

  it('an answer the asking chat has not got yet is not read out with its decision', async () => {
    const { call, commands } = setup()
    const words = { permissionText: 'Approved: only staging', permissionNote: 'only staging' }
    const listed = async (permissionDelivery: string) => {
      const [decision] = commands.pulseListDecisions()
      const sentContext = readOutgoingSentContext({ ...words, permissionDelivery })
      vi.spyOn(commands, 'pulseListDecisions').mockReturnValueOnce([{ ...decision, sentContext }])
      const snapshot = await commands.pulseSnapshotOffMain()
      vi.spyOn(commands, 'pulseSnapshotOffMain').mockResolvedValueOnce({
        ...snapshot,
        decisions: [{ ...decision, sentContext }]
      })
      const read = await Promise.all(['pulse.listDecisions', 'pulse.snapshot'].map((m) => call(m)))
      return read.map((answer) => JSON.stringify(answer).includes('only staging'))
    }
    await call('pulse.logDecision', { title: 'Ship Monday', source: 'agent' })
    expect(await listed('failed')).toEqual([false, false])
    expect(await listed('pending')).toEqual([false, false])
    expect(await listed('delivered')).toEqual([true, true])
  })

  it('rejects bad params before they reach the database', async () => {
    const { call } = setup()
    await expect(call('pulse.addWaiting', { direction: 'sideways', title: 'x' })).rejects.toThrow()
    await expect(call('pulse.addDraft', { kind: 'message', source: 'agent' })).rejects.toThrow(
      /Draft body is required/
    )
  })

  it('refuses a forged approval card, which only the outgoing gate may raise', async () => {
    const { call } = setup()
    await expect(
      call('pulse.addInboxItem', {
        kind: 'outgoing-approval',
        title: 'Approve an outgoing action',
        body: 'Slack · send message\nhi',
        refKind: 'draft',
        refId: 'real-draft-with-other-text'
      })
    ).rejects.toThrow(/only from the outgoing gate/)
    expect(await call('pulse.listInbox')).toEqual([])
  })

  it('refuses forged Slack message cards, which only Orca+ reading Slack may raise', async () => {
    const { call } = setup()
    for (const kind of ['hq-intake', 'hq-waiting-reply']) {
      await expect(
        call('pulse.addInboxItem', { kind, title: 'To work: someone', refId: '{}' })
      ).rejects.toThrow(/only from Orca\+ reading Slack/)
    }
    expect(await call('pulse.listInbox')).toEqual([])
  })

  it("will not close an approval card the gate raised, which only the owner's decision closes", async () => {
    const { call, commands } = setup()
    const { record: item } = commands.pulseAddInboxItem({
      kind: 'outgoing-approval',
      title: 'Approve an outgoing action',
      body: 'Slack · send message\nhi',
      refKind: 'draft',
      refId: 'held-draft'
    })
    await expect(call('pulse.markInboxDone', { id: item.id })).rejects.toThrow(/owner decides/)
    expect(await call('pulse.listInbox')).toMatchObject([{ id: item.id, doneAt: null }])
  })

  it('offers no way to approve a draft or report its delivery', async () => {
    const { dispatcher } = setup()
    for (const method of ['pulse.decideDraft', 'pulse.markDraftDelivery']) {
      const response = await dispatcher.dispatch({ id: randomUUID(), authToken: '', method })
      expect(response.ok).toBe(false)
    }
    expect(PULSE_METHODS.map((m) => m.name).filter((n) => /decide|deliver/i.test(n))).toEqual([])
  })
})

it('accepts a phone Done only for the displayed ledger version and releases its legacy wait', async () => {
  const { call, commands } = setup()
  const card = {
    channel: 'DANN01',
    ts: '1',
    threadTs: null,
    author: 'Ann',
    authorSlackId: 'UANN',
    venue: 'dm' as const,
    text: 'Latest',
    links: [],
    files: [],
    permalink: null,
    at: 1000,
    conversationId: 'thread',
    lastTs: '2',
    repoId: null,
    project: null,
    summary: 'Check'
  }
  const refId = JSON.stringify(card)
  const { record } = commands.pulseAddInboxItem({ kind: 'hq-intake', title: 'Request', refId })
  const turns = commands.pulseIntake().turns
  turns.claim(
    { ...card, conversationId: undefined },
    { operation: 'legacy', message: 'message', chat: 'lead', scope: 'work' }
  )
  const done = (confirmedRef?: string) =>
    call('pulse.markInboxDone', { id: record.id, action: 'done', confirmedRef })
  await expect(done()).rejects.toThrow(/request changed/)
  await expect(done(JSON.stringify({ ...card, text: 'Old' }))).rejects.toThrow(/request changed/)
  expect(turns.lookup(card)?.legacy).toBe(true)
  await done(refId)
  expect(turns.lookup({ ...card, lastTs: '3' })).toBeNull()
  expect(await call('pulse.listInbox')).toEqual([])
})
