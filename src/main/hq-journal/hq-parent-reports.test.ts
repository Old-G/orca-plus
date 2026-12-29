import { afterEach, describe, it, expect } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqParentReports } from './hq-parent-reports'
import { hqPhoneUnsentRows } from './hq-phone-send'
import { createHqThreads, type HqThreadsDeps } from './hq-journal-threads'

const databases: PulseDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})
function setup() {
  const db = new PulseDb(':memory:')
  databases.push(db)
  let at = 10000
  let visible = true
  const sent: { to: string; prompt: string; operationId: string }[] = []
  const pulse: HqThreadsDeps['pulse'] = {
    record: (rows) => db.recordJournal(rows),
    list: (q) => db.listJournal(q),
    getEntry: (id) => db.getJournalEntry(id),
    noteSessions: (rows) => db.noteSessions(rows),
    getSession: (id) => db.getSession(id),
    listSessionsByAddress: (a) => db.listSessionsByAddress(a),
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
    openTabs: () => new Set(visible ? ['parent', 'child'] : ['child']),
    scope: async ({ sessionId }: { sessionId?: string | null }) =>
      !sessionId || sessionId === 'parent'
        ? {
            kind: 'overview' as const,
            sessionId: sessionId ?? null,
            worktreeId: sessionId ? 'hq' : null
          }
        : {
            kind: 'room' as const,
            sessionId: sessionId ?? null,
            room: 'home',
            project: 'acme',
            worktreeId: 'repo'
          }
  }
  const deps = {
    ...common,
    parent: db.chats.reportParent,
    busy: () => false,
    deliver: async (to: string, prompt: string, operationId: string) => {
      sent.push({ to, prompt, operationId })
      return true
    }
  }
  const relay = createHqParentReports(deps)
  const threads = createHqThreads({
    onReport: relay.observe,
    ...common,
    sessionName: (id) => id,
    sessionWorkspace: () => null,
    deliver: async () => true,
    reopen: () => false,
    wait: async () => {}
  })
  async function start() {
    await threads.report(
      { sessionId: 'parent' },
      { address: 'hq/dispatcher', done: 'Waiting for a worker' }
    )
    db.chats.link({ sessionId: 'child', parentSessionId: 'parent', via: 'launch', at: at++ })
  }
  return {
    db,
    threads,
    relay,
    start,
    sent,
    deps,
    show: (open: boolean) => {
      visible = open
    }
  }
}

describe('reports to supervising chats', () => {
  it('delivers the decision once, even when the stop hook recorded a plain summary', async () => {
    const { db, threads, relay, start, sent, deps } = setup()
    await start()
    const { entry } = await threads.report(
      { sessionId: 'child' },
      { done: 'MR !17 готов. Выкатка только после твоего «да».' }
    )
    expect(relay.pending()).toBe(true)
    await Promise.all([relay.flush(), relay.flush()])
    const replay = createHqParentReports(deps)
    replay.observe(entry)
    await replay.flush()
    expect(sent.map((s) => s.to)).toEqual(['parent'])
    expect(sent[0].prompt).toContain('NEEDS DECISION')
    expect(sent[0].prompt).toContain('!17')
    expect(
      db.listJournal({ kind: 'chat.message', sessionId: 'parent' }).map((row) => row.replyTo)
    ).toEqual([entry.id])
    expect(db.getJournalEntry(entry.id)?.status).toBe('done')
  })

  it('delivers a worker’s DONE and its question while a message that did not go waits on the owner', async () => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const [card] = hqPhoneUnsentRows(
      { workspace: 'home', project: 'acme', address: null, sessionId: 'child' },
      'Ship it',
      null,
      null,
      'op-1',
      50
    )
    db.recordJournal([card])
    await threads.report({ sessionId: 'child' }, { done: 'MR !19', ask: 'Release?' })
    await relay.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toContain('Release?')
    await threads.report({ sessionId: 'child' }, { done: 'DONE: MR !19 merged' })
    await relay.flush()
    expect(sent).toHaveLength(2)
    expect(sent[1].prompt).toContain('MR !19 merged')
    expect(db.listJournal({ dedupeKey: card.dedupeKey ?? undefined })[0].status).toBe('open')
  })

  it('keeps a closed parent asleep, retries a refused delivery with the same id and records only acceptance', async () => {
    const { db, threads, start, sent, deps, show } = setup()
    await start()
    show(false)
    await threads.report({ sessionId: 'child' }, { done: 'MR !18', ask: 'Release?' })
    const first = createHqParentReports(deps)
    expect(first.pending()).toBe(true)
    await first.flush()
    expect(sent).toEqual([])
    show(true)
    const resumed = createHqParentReports({
      ...deps,
      deliver: async (...args: Parameters<typeof deps.deliver>) => {
        await deps.deliver(...args)
        return false
      }
    })
    await resumed.flush()
    expect(db.listJournal({ kind: 'chat.message' })).toHaveLength(0)
    await createHqParentReports(deps).flush()
    expect(sent).toHaveLength(2)
    expect(sent[0].operationId).toBe(sent[1].operationId)
    expect(db.listJournal({ kind: 'chat.message' })).toHaveLength(1)
  })

  it('does not echo an explicit report, replay a superseded one, or send after a detach', async () => {
    const { db, threads, start, relay, sent } = setup()
    await start()
    const from = { sessionId: 'child' }
    await threads.report(from, { done: 'First update' })
    await threads.send(from, { address: 'parent', text: 'DONE · First update' })
    await relay.flush()
    expect(sent).toEqual([])
    await threads.report(from, { done: 'MR !18', ask: 'Ship?' })
    await threads.report(from, { done: 'Already handled' })
    await relay.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toContain('Already handled')
    const third = await threads.report(from, { done: 'Update after reassignment' })
    db.chats.moveLead({
      chat: third.address,
      sessionId: 'child',
      fromLead: 'parent',
      toLead: 'none',
      toSessionId: '',
      at: 20000
    })
    await relay.flush()
    expect(sent).toHaveLength(1)
  })

  const blocked = 'BLOCKED · T5: no access to host-a'
  it.each([
    [
      'a second different request after a blocker still reaches the Lead',
      { done: 'WAITING FOR LEAD · T6: ship now or wait?' },
      'WAITING FOR LEAD'
    ],
    [
      'a request with marks around its status is still a request',
      { done: '**WAITING FOR LEAD** · roll T6 back or wait' },
      'WAITING FOR LEAD'
    ],
    [
      'the end of a block reaches the Lead',
      { done: 'The access came, T5 is merged' },
      'TURN REPORT'
    ]
  ])('%s', async (_name, report, status) => {
    const { threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: blocked })
    await threads.report(child, report)
    await relay.flush()
    expect(sent.map((x) => x.to)).toEqual(['parent'])
    expect(sent[0].prompt).toContain(`Orca+ · ${status} · `)
  })

  it('a done of the previous turn does not hide the next report', async () => {
    const { threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
    await threads.report(child, { done: 'T5 is merged and deployed to staging.' })
    await relay.flush()
    await threads.report(child, { done: 'T5 is merged and deployed to production.' })
    await relay.flush()
    expect(sent.at(-1)?.prompt).toContain('deployed to production')
  })

  it('keeps an unanswered question through unrelated messages and includes it even in a long report', async () => {
    const { threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'Started the review' })
    await threads.report(child, {
      done: 'a'.repeat(1500),
      ask: 'Release this change?',
      next: 'b'.repeat(1200)
    })
    await relay.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toContain('Release this change?')
  })

  it('follows only a confirmed successor on retry and receipts the exact recipient', async () => {
    const { db, threads, relay, start, sent, deps } = setup()
    await start()
    const { entry } = await threads.report({ sessionId: 'child' }, { done: 'Ready for review' })
    threads.handoff('parent', 'next')
    const current = createHqParentReports({
      ...deps,
      openTabs: () => new Set(['next']),
      scope: async ({ sessionId }) =>
        sessionId === 'next'
          ? { kind: 'overview', sessionId, worktreeId: 'hq' }
          : deps.scope({ sessionId })
    })
    await current.flush()
    await relay.flush()
    expect(sent.map((x) => x.to)).toEqual(['next'])
    expect(db.listJournal({ kind: 'chat.message', sessionId: 'next' })[0]?.replyTo).toBe(entry.id)
  })

  it('records expiry for manual recovery once without reviving a closed chat', async () => {
    const { db, threads, start, sent, deps, show } = setup()
    await start()
    show(false)
    const { entry } = await threads.report({ sessionId: 'child' }, { done: 'BLOCKED · no access' })
    const retry = createHqParentReports({ ...deps, now: () => entry.at + 86_400_000 })
    await retry.flush()
    await retry.flush()
    expect(db.listJournal({ kind: 'chat.report-delivery', status: 'open' })).toEqual([])
    expect(sent).toHaveLength(0)
    expect(
      db.listJournal({ source: 'worker-report-recovery', status: 'open' }).map((r) => r.replyTo)
    ).toEqual([entry.id])
  })

  it('keeps the open question ahead of an automatic finish observed later', async () => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const { entry } = await threads.report(
      { sessionId: 'child' },
      { done: 'Checked', ask: 'Proceed?' }
    )
    db.recordJournal([
      {
        ...entry,
        at: entry.at + 1,
        source: 'chat-finished',
        title: 'Checked',
        body: 'Checked',
        status: 'done',
        needs: 'nobody',
        dedupeKey: 'finish:child'
      }
    ])
    relay.observe(db.listJournal({ source: 'chat-finished' })[0])
    await relay.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toContain('Proceed?')
  })

  it('recovers a committed native admission before a replacement can receive it again', async () => {
    const { db, threads, start, sent, deps } = setup()
    await start()
    const { entry } = await threads.report({ sessionId: 'child' }, { done: 'Ready' })
    threads.handoff('parent', 'next')
    await createHqParentReports({
      ...deps,
      receipt: async () => ({ sessionId: 'parent', kind: 'queued', at: entry.at + 1 })
    }).flush()
    expect(sent).toHaveLength(0)
    expect(
      db.listJournal({ kind: 'chat.message' }).map((row) => [row.sessionId, row.replyTo])
    ).toEqual([['parent', entry.id]])
  })

  it('leaves cross-host jobs pending and does not starve the next page behind closed tabs', async () => {
    const { db, threads, start, sent, deps } = setup()
    await start()
    for (let i = 0; i < 66; i++) {
      const id = `worker${i}`
      db.chats.link({ sessionId: id, parentSessionId: 'parent', via: 'launch', at: 10000 })
      await threads.report({ sessionId: id }, { done: `Update ${i}` })
    }
    const retry = createHqParentReports({ ...deps, sameHost: (a) => a === 'worker65' })
    await retry.flush()
    await retry.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toContain('Update 65')
    expect(retry.pending()).toBe(true)
  })

  it('does not let a failed delivery stop a different worker’s report', async () => {
    const { db, threads, start, sent, deps } = setup()
    await start()
    db.chats.link({ sessionId: 'other', parentSessionId: 'parent', via: 'launch', at: 10000 })
    await threads.report({ sessionId: 'child' }, { done: 'Report A' })
    await threads.report({ sessionId: 'other' }, { done: 'Report B' })
    const next = createHqParentReports({
      ...deps,
      deliver: async (...args: Parameters<typeof deps.deliver>) => {
        if (args[1].includes('Report B')) {
          throw new Error('not available')
        }
        return deps.deliver(...args)
      }
    })
    await next.flush()
    expect(sent).toHaveLength(1)
    expect(sent[0].prompt).toContain('Report A')
    expect(next.pending()).toBe(true)
  })

  it('does not turn a closed decision into a new request, or trust a mismatched parent workspace', async () => {
    const { threads, start, relay, sent, deps } = setup()
    await start()
    const { entry } = await threads.report(
      { sessionId: 'child' },
      { done: 'Candidate', ask: 'Ship?' }
    )
    await threads.send({}, { address: 'child', replyTo: entry.id, text: 'No' })
    await relay.flush()
    await threads.report({ sessionId: 'child' }, { done: 'New update' })
    await createHqParentReports({
      ...deps,
      scope: async ({ sessionId }) => ({
        kind: 'room',
        room: 'home',
        sessionId: sessionId ?? null,
        worktreeId: 'repo',
        project: 'acme'
      })
    }).flush()
    expect(sent).toHaveLength(0)
  })
})

it('routes through closed supervisors to the nearest verified open lead, once, even after restart', async () => {
  const { db, threads, start, relay, sent, deps } = setup()
  await start()
  await threads.report({ sessionId: 'child' }, { done: 'Delegating' })
  db.chats.link({ sessionId: 'worker', parentSessionId: 'child', via: 'launch', at: 10000 })
  const { entry } = await threads.report(
    { sessionId: 'worker' },
    { done: 'Ready. Continue?\nНе закрывай: жду ответа.' }
  )
  db.noteSessions([{ ...db.getSession('child')!, state: 'closed', at: 20000 }])
  const next = createHqParentReports({ ...deps, openTabs: () => new Set(['parent']) })
  await next.flush()
  await relay.flush()
  const receipts = db
    .listJournal({ kind: 'chat.message', sessionId: 'parent' })
    .filter((r) => r.replyTo === entry.id)
  expect(receipts).toHaveLength(1)
  expect(sent.filter((x) => x.prompt.includes(entry.id)).map((x) => x.to)).toEqual(['parent'])
  expect(sent.find((x) => x.prompt.includes(entry.id))?.prompt).toContain('NEEDS DECISION')
})

it('never bypasses an absent tab, a busy supervisor or a cross-host intermediate', async () => {
  const { db, threads, start, sent, deps } = setup()
  await start()
  await threads.report({ sessionId: 'child' }, { done: 'Delegating' })
  db.chats.link({ sessionId: 'worker', parentSessionId: 'child', via: 'launch', at: 10000 })
  const { entry } = await threads.report({ sessionId: 'worker' }, { done: 'Ready' })
  const openTabs = () => new Set(['parent'])
  await createHqParentReports({ ...deps, openTabs }).flush()
  db.noteSessions([{ ...db.getSession('child')!, state: 'closed', at: 20000 }])
  await createHqParentReports({ ...deps, openTabs, busy: (id) => id === 'child' }).flush()
  await createHqParentReports({
    ...deps,
    openTabs,
    sameHost: (a, b) => a !== 'child' && b !== 'child'
  }).flush()
  expect(sent.some((x) => x.prompt.includes(entry.id))).toBe(false)
  expect(
    db.listJournal({ kind: 'chat.report-delivery', sessionId: 'worker', status: 'open' })
  ).toHaveLength(1)
})

it.each(['BLOCKED', 'T3 BLOCKED'])(
  'keeps %s visible on Board when there is no open supervisor',
  async (status) => {
    const { db, threads, start, relay, sent, show, deps } = setup()
    await start()
    show(false)
    db.noteSessions([{ ...db.getSession('parent')!, state: 'closed', at: 20000 }])
    const { entry } = await threads.report(
      { sessionId: 'child' },
      { done: `${status} · no access` }
    )
    await relay.flush()
    expect(db.listJournal({ source: 'worker-report-recovery' })).toEqual([])
    const later = createHqParentReports({ ...deps, now: () => 20000 + 10 * 60_000 })
    await later.flush()
    await later.flush()
    expect(
      db.listJournal({ source: 'worker-report-recovery', status: 'open' }).map((x) => x.replyTo)
    ).toEqual([entry.id])
    expect(sent).toEqual([])
  }
)

it('closes a plain turn report quietly once no supervisor is left', async () => {
  const { db, threads, start, deps, sent } = setup()
  await start()
  db.noteSessions([{ ...db.getSession('parent')!, state: 'closed', at: 20000 }])
  await threads.report({ sessionId: 'child' }, { done: 'Checked the logs' })
  await createHqParentReports({ ...deps, now: () => 20000 + 10 * 60_000 }).flush()
  expect(db.listJournal({ source: 'worker-report-recovery' })).toEqual([])
  expect(db.listJournal({ kind: 'chat.report-delivery', status: 'open' })).toEqual([])
  expect(sent).toEqual([])
})

it('carries lead questions, evidence and the continuation address once without turning them into owner actions', async () => {
  const { threads, start, sent, relay, deps } = setup()
  await start()
  const { entry } = await threads.report(
    { sessionId: 'child' },
    {
      done: 'WAITING FOR LEAD · Which release?',
      next: 'Verify the package',
      links: ['https://example.test/build/12']
    }
  )
  const summary = {
    ...entry,
    at: entry.at + 1,
    body: 'Turn ended',
    title: 'Turn ended',
    source: 'chat-finished',
    dedupeKey: 'last-summary'
  }
  const { id: _id, ...input } = summary
  deps.pulse.record([input])
  relay.observe(deps.pulse.list({ dedupeKey: 'last-summary' })[0])
  await relay.flush()
  await relay.flush()
  expect(sent).toHaveLength(1)
  expect(entry.needs).toBe('nobody')
  expect(sent[0].to).toBe('parent')
  expect(sent[0].prompt).toContain('WAITING FOR LEAD')
  expect(sent[0].prompt).toContain('Verify the package')
  expect(sent[0].prompt).toContain('https://example.test/build/12')
  expect(sent[0].prompt).toContain('Session: child')
})

describe('delivery cards', () => {
  const cards = (db: PulseDb) =>
    db.listJournal({ source: 'worker-report-recovery', status: 'open' }).map((row) => row.replyTo)
  const jobs = (db: PulseDb) =>
    db.listJournal({ kind: 'chat.report-delivery', status: 'open' }).map((row) => row.replyTo)
  type Setup = ReturnType<typeof setup>

  function moveTo({ db }: Setup, toLead: string, at = 20000) {
    db.chats.moveLead({
      chat: db.getSession('child')!.address!,
      sessionId: 'child',
      fromLead: 'parent',
      toLead,
      toSessionId: toLead === 'none' ? '' : toLead,
      at
    })
  }
  function secondLead({ db, deps }: Setup) {
    db.noteSessions([
      { ...db.getSession('parent')!, sessionId: 'lead2', address: 'hq/lead2', at: 10000 }
    ])
    return {
      ...deps,
      openTabs: () => new Set(['lead2']),
      scope: async (from: { sessionId?: string | null }) =>
        from.sessionId === 'lead2'
          ? { kind: 'overview' as const, sessionId: 'lead2', worktreeId: 'hq' }
          : deps.scope(from)
    }
  }
  const close = ({ db }: Setup, id: string, at = 20000) =>
    db.noteSessions([{ ...db.getSession(id)!, state: 'closed', at }])

  it.each(['none', 'lead2'])(
    'a turn report never becomes a delivery card when its lead changed (%s)',
    async (lead) => {
      const t = setup()
      await t.start()
      await t.threads.report({ sessionId: 'child' }, { done: 'Checked the logs' })
      const deps = secondLead(t)
      moveTo(t, lead)
      await createHqParentReports(deps).flush()
      expect(t.sent.map((x) => x.to)).toEqual(lead === 'none' ? [] : ['lead2'])
      expect(t.db.listJournal({ source: 'worker-report-recovery' })).toEqual([])
      expect(jobs(t.db)).toEqual([])
    }
  )

  it.each(['expired', 'receipt'])('a turn report is dropped without a card: %s', async (why) => {
    const t = setup()
    await t.start()
    t.show(false)
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'Checked the logs' })
    await createHqParentReports({
      ...t.deps,
      now: () => entry.at + 86_400_000,
      receipt: async () => {
        if (why === 'receipt') {
          throw new Error('unreadable')
        }
        return null
      }
    }).flush()
    expect(t.db.listJournal({ source: 'worker-report-recovery' })).toEqual([])
    expect(jobs(t.db)).toEqual([])
  })

  it('a blocked report goes to the lead that took over', async () => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · no access' })
    const deps = secondLead(t)
    moveTo(t, 'lead2')
    await createHqParentReports(deps).flush()
    expect(t.sent.map((x) => x.to)).toEqual(['lead2'])
    expect(t.sent[0].prompt).toContain('Orca+ · BLOCKED · ')
    expect(t.db.listJournal({ source: 'worker-report-recovery' })).toEqual([])
  })

  it('a blocked report of a continued chat goes to the lead of the chat that continues it', async () => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · no access' })
    t.threads.handoff('child', 'child2')
    await t.relay.flush()
    expect(t.sent.map((x) => x.to)).toEqual(['parent'])
    expect(t.db.listJournal({ source: 'worker-report-recovery' })).toEqual([])
  })

  it.each([
    'BLOCKED · no access',
    'NEEDS DECISION · A or B',
    'T1 заблокирован: нет доступа',
    'MR !7 стоит до твоего ответа',
    'T2 остановлен и ждёт решения лида'
  ])('a blocked report nobody can take still asks the owner (%s)', async (done) => {
    const t = setup()
    await t.start()
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done })
    moveTo(t, 'none')
    close(t, 'child')
    await t.relay.flush()
    await t.relay.flush()
    expect(cards(t.db)).toEqual([entry.id])
    expect(t.sent).toEqual([])
  })

  it('a later turn report does not lose a blocked one that nobody took', async () => {
    const t = setup()
    await t.start()
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    await t.threads.report({ sessionId: 'child' }, { done: 'Saved the branch' })
    moveTo(t, 'none')
    await t.relay.flush()
    await t.relay.flush()
    expect(cards(t.db)).toEqual([entry.id])
  })

  it.each([
    ['DONE · T1', 'Saved the branch'],
    ['**DONE · T1 merged**', null]
  ])('a DONE settles a blocked report whatever follows it (%s)', async (done, after) => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    moveTo(t, 'none')
    await t.relay.flush()
    await t.threads.report({ sessionId: 'child' }, { done })
    if (after) {
      await t.threads.report({ sessionId: 'child' }, { done: after })
    }
    await t.relay.flush()
    await t.relay.flush()
    expect(cards(t.db)).toEqual([])
    expect(t.sent).toEqual([])
  })

  it('the summary of the same turn does not hide a blocked report nobody took', async () => {
    const t = setup()
    await t.start()
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    moveTo(t, 'none')
    const { id: _id, ...row } = entry
    t.db.recordJournal([
      { ...row, at: entry.at + 1, source: 'chat-finished', dedupeKey: 'finish:child' }
    ])
    t.relay.observe(t.db.listJournal({ source: 'chat-finished' })[0])
    await t.relay.flush()
    expect(cards(t.db)).toEqual([entry.id])
  })

  it('a blocked report still reaches the lead when a plain one and a handoff follow it', async () => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    await t.threads.report({ sessionId: 'child' }, { done: 'Handoff saved' })
    t.threads.handoff('child', 'child2')
    await t.relay.flush()
    await t.relay.flush()
    expect(t.sent.map((x) => x.to)).toEqual(['parent'])
    expect(t.sent[0].prompt).toContain('BLOCKED · T1')
  })

  it.each([
    ['Saved the branch', 1],
    ['DONE · T1 merged', 0]
  ])('an open card and a later report of its chat: %s', async (done, left) => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    moveTo(t, 'none')
    await t.relay.flush()
    await t.threads.report({ sessionId: 'child' }, { done })
    await t.relay.flush()
    expect(cards(t.db)).toHaveLength(left)
  })

  it('a plain report the lead got does not close the card of a question it did not get', async () => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    close(t, 'parent')
    const later = createHqParentReports({ ...t.deps, now: () => 20000 + 10 * 60_000 })
    await later.flush()
    await t.threads.report({ sessionId: 'child' }, { done: 'Saved the branch' })
    t.db.noteSessions([{ ...t.db.getSession('parent')!, state: 'waiting', at: 700_000 }])
    await later.flush()
    await later.flush()
    expect(t.sent.filter((x) => x.prompt.includes('BLOCKED · T1'))).toHaveLength(1)
    expect(t.sent).toHaveLength(2)
    expect(cards(t.db)).toEqual([])
  })

  it('a question the chat sent its lead itself is not sent again after a later report', async () => {
    const t = setup()
    await t.start()
    const child = { sessionId: 'child' }
    await t.threads.send(child, { address: 'parent', text: 'BLOCKED · T1' })
    await t.threads.report(child, { done: 'BLOCKED · T1' })
    await t.threads.report(child, { done: 'Handoff saved' })
    t.threads.handoff('child', 'child2')
    await t.relay.flush()
    await t.relay.flush()
    expect(t.sent).toEqual([])
    expect(cards(t.db)).toEqual([])
  })

  it('a chat two others continue keeps its question', async () => {
    const t = setup()
    await t.start()
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    const child = t.db.getSession('child')!
    for (const sessionId of ['child2', 'child3']) {
      t.db.noteSessions([{ ...child, sessionId, parentSessionId: 'child', at: 21000 }])
    }
    await t.relay.flush()
    expect(cards(t.db)).toEqual([entry.id])
  })

  it('a delivery card closes once another chat continues its chat', async () => {
    const t = setup()
    await t.start()
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    moveTo(t, 'none')
    await t.relay.flush()
    expect(cards(t.db)).toEqual([entry.id])
    t.threads.handoff('child', 'child2')
    expect(t.db.listJournal({ needs: 'owner', status: 'open' })).toEqual([])
  })

  it.each([
    ['its card was open', true],
    ['it had no card yet', false]
  ])(
    'a question nobody took reaches the lead its next chat gets, once: %s',
    async (_when, card) => {
      const t = setup()
      await t.start()
      await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
      moveTo(t, 'none')
      if (card) {
        await t.relay.flush()
      }
      t.threads.handoff('child', 'child2')
      await t.relay.flush()
      expect(t.sent).toEqual([])
      expect(t.db.listJournal({ needs: 'owner', status: 'open' })).toEqual([])
      t.db.chats.moveLead({
        chat: t.db.getSession('child2')!.address!,
        sessionId: 'child2',
        fromLead: 'none',
        toLead: 'parent',
        toSessionId: 'parent',
        at: 30000
      })
      await createHqParentReports(t.deps).flush()
      await createHqParentReports(t.deps).flush()
      expect(t.sent.map((x) => x.to)).toEqual(['parent'])
      expect(t.sent[0].prompt).toContain('BLOCKED · T1')
      expect(createHqParentReports(t.deps).pending()).toBe(false)
    }
  )

  it.each(['DONE · T1 merged', 'BLOCKED · T1, still no access', null])(
    'a question carried past a handoff ends with the next chat (%s)',
    async (done) => {
      const t = setup()
      await t.start()
      await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
      moveTo(t, 'none')
      await t.relay.flush()
      t.threads.handoff('child', 'child2')
      if (done) {
        await t.threads.report({ sessionId: 'child2' }, { done })
      } else {
        close(t, 'child2', 40000)
      }
      await t.relay.flush()
      expect(t.relay.pending()).toBe(false)
    }
  )

  it.each([
    ['DONE · T1 merged', null],
    ['DONE · T1 merged', 'DONE · T2 merged'],
    ['DONE · T1 merged. Выкатка только после твоего «да».', null]
  ])('a DONE reaches the Lead though the next chat ended first (%s, %s)', async (done, next) => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done })
    t.threads.handoff('child', 'child2')
    if (next) {
      await t.threads.report({ sessionId: 'child2' }, { done: next })
    }
    close(t, 'child2', 40000)
    await t.relay.flush()
    expect(t.sent.filter((x) => x.prompt.includes('T1 merged')).map((x) => x.to)).toEqual([
      'parent'
    ])
  })

  it('a card whose chat was continued without closing it leaves the owner after a restart', async () => {
    const t = setup()
    await t.start()
    await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
    moveTo(t, 'none')
    await t.relay.flush()
    const child = t.db.getSession('child')!
    t.db.noteSessions([{ ...child, sessionId: 'child2', parentSessionId: 'child', at: 21000 }])
    const restarted = createHqParentReports(t.deps)
    expect(restarted.pending()).toBe(true)
    await restarted.flush()
    expect(t.db.listJournal({ needs: 'owner', status: 'open' })).toEqual([])
  })

  it.each([0, 3])(
    'a card closes once its lead is open again %s days later, sent once',
    async (days) => {
      const t = setup()
      await t.start()
      const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'BLOCKED · T1' })
      close(t, 'parent')
      const later = { ...t.deps, now: () => 20000 + 10 * 60_000 }
      await createHqParentReports(later).flush()
      expect(cards(t.db)).toEqual([entry.id])
      t.db.noteSessions([{ ...t.db.getSession('parent')!, state: 'waiting', at: 700_000 }])
      const reopened = { ...later, now: () => later.now() + days * 86_400_000 }
      await createHqParentReports(reopened).flush()
      await createHqParentReports(reopened).flush()
      expect(t.sent.map((x) => x.to)).toEqual(['parent'])
      // The host refuses a new operation dated more than a day back.
      expect(reopened.now() - Number(t.sent[0].operationId.slice(0, 13))).toBeLessThan(86_400_000)
      expect(cards(t.db)).toEqual([])
    }
  )

  it('a card already open for a turn report closes after a restart', async () => {
    const t = setup()
    await t.start()
    const { entry } = await t.threads.report({ sessionId: 'child' }, { done: 'Checked the logs' })
    const { id: _id, ...row } = entry
    t.db.recordJournal([
      {
        ...row,
        needs: 'owner:decide',
        status: 'open',
        replyTo: entry.id,
        source: 'worker-report-recovery',
        dedupeKey: `worker-report:recovery:${entry.id}`
      }
    ])
    await t.relay.flush()
    expect(cards(t.db)).toEqual([])
  })
})
