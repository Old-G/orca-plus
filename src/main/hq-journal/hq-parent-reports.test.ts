import { afterEach, describe, it, expect } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqParentReports } from './hq-parent-reports'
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
    },
    later: (ms: number) => {
      at += ms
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

  it.each([
    ['DONE · T5 is merged', 'The branch is merged. This chat can be closed.'],
    ['T5 DONE · merged', 'The branch is merged. This chat can be closed.']
  ])('no turn report after the chat reported DONE: %s', async (own, closing) => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: own })
    await threads.report(child, { done: closing })
    await relay.flush()
    expect(sent).toEqual([])
    expect(relay.pending()).toBe(false)
    expect(
      db.listJournal({ source: 'chat-send', sessionId: 'parent' }).map((row) => row.body)
    ).toEqual([own])
  })

  it('still sends the closing words of the next turn, which has no DONE of its own', async () => {
    const { threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
    await threads.report(child, { done: 'The branch is merged.' })
    await relay.flush()
    await threads.report(child, { done: 'Fixed the typo you asked about.' })
    await relay.flush()
    expect(sent.map((x) => x.to)).toEqual(['parent'])
    expect(sent[0].prompt).toContain('Fixed the typo')
  })

  it.each([
    ['a question to the owner', 'DONE · T5 is merged', { done: 'T5 is merged', ask: 'Ship it?' }],
    [
      'a question to the owner after its own NEEDS DECISION',
      'NEEDS DECISION · T5: ship now?',
      { done: 'Asked the Lead', ask: 'Ship it?' }
    ],
    [
      'a decision it needs now',
      'DONE · T5 is merged',
      { done: 'NEEDS DECISION · T6: which host?' }
    ],
    ['a block it hit after', 'DONE · T5 is merged', { done: 'BLOCKED · T6: no access to host-a' }],
    ['a block it got past', 'BLOCKED · T5: no access to host-a', { done: 'DONE · T5 is merged' }],
    [
      'a second different request after a blocker still reaches the Lead',
      'BLOCKED · T5: no access to host-a',
      { done: 'WAITING FOR LEAD · T6: ship now or wait?' }
    ],
    [
      'another decision after its own NEEDS DECISION',
      'NEEDS DECISION · T5: ship now?',
      { done: 'NEEDS DECISION · T6: which host?' }
    ],
    [
      'a marked-up request after a blocker',
      'BLOCKED · T5: no access to host-a',
      { done: '**WAITING FOR LEAD** · roll T6 back or wait' }
    ],
    [
      'a marked-up request after a DONE',
      'DONE · T5 is merged',
      { done: '**WAITING FOR LEAD** · roll T6 back or wait' }
    ],
    ['a question after a DONE', 'DONE · T5 is merged', { done: 'Merged. Should I start on T6?' }],
    [
      'plain words after a block',
      'BLOCKED · T5: no access to host-a',
      { done: 'The access came, T5 is merged.' }
    ],
    ['no status in its own message', 'Merged T5, going on', { done: 'Checked the logs' }]
  ])('still tells the Lead: %s', async (_name, own, report) => {
    const { threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: own })
    await threads.report(child, report)
    await relay.flush()
    expect(sent.map((x) => x.to)).toEqual(['parent'])
  })

  it('tells the Lead how work ended that went on after its own report', async () => {
    const { threads, relay, start, sent, later } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'BLOCKED · T5: no access to host-a' })
    later(5 * 60_000)
    await threads.report(child, { done: 'The access came, T5 is merged.' })
    await relay.flush()
    expect(sent.map((x) => x.to)).toEqual(['parent'])
  })

  it('tells the Lead the answer to what it asked right after a DONE', async () => {
    const { db, threads, relay, start, sent, later } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
    const { entry } = await threads.report(child, { done: 'The branch is merged.' })
    await relay.flush()
    await threads.send({ sessionId: 'parent' }, { address: 'child', text: 'Which host runs it?' })
    later(1_000)
    const { id: _id, ...row } = entry
    db.recordJournal([
      {
        ...row,
        at: entry.at + 1_000,
        title: 'It runs on host-a',
        body: 'Done: It runs on host-a.',
        source: 'chat-finished',
        dedupeKey: 'finish:child'
      }
    ])
    relay.observe(db.listJournal({ source: 'chat-finished' })[0])
    await relay.flush()
    expect(sent.map((x) => x.prompt.includes('It runs on host-a'))).toEqual([true])
  })

  it('does not take a DONE sent to another chat for a report to the Lead', async () => {
    const { threads, relay, start, sent } = setup()
    await start()
    await threads.report({ sessionId: 'peer' }, { done: 'Reviewing' })
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'acme/peer', text: 'DONE · T5 is merged' })
    await threads.report(child, { done: 'The branch is merged.' })
    await relay.flush()
    expect(sent.map((x) => x.to)).toEqual(['parent'])
  })

  it('reads the chat’s own words in a reply, not the title it quotes', async () => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    const asked = async (text: string) => {
      await threads.send({ sessionId: 'parent' }, { address: 'child', text })
      return db.listJournal({ source: 'chat-send', sessionId: 'child', limit: 1 })[0].id
    }
    const replyTo = await asked('How is T5?')
    await threads.send(child, { address: 'parent', replyTo, text: 'DONE · T5 is merged' })
    await threads.report(child, { done: 'Answered the Lead.' })
    await relay.flush()
    expect(sent).toEqual([])
    const again = await asked('And T6?')
    await threads.send(child, { address: 'parent', replyTo: again, text: 'T6 is halfway' })
    await threads.report(child, { done: 'Answered the Lead again.' })
    await relay.flush()
    expect(sent.map((x) => x.prompt.includes('Answered the Lead again.'))).toEqual([true])
  })

  it.each([
    ['the finished-chat row comes second', 1],
    ['the finished-chat row comes first', -1]
  ])('counts the two rows one turn leaves as one turn: %s', async (_name, shift) => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.report(child, { done: 'Turn one' })
    await relay.flush()
    expect(sent).toHaveLength(1)
    await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
    const { entry } = await threads.report(child, { done: 'The branch is merged.' })
    const { id: _id, ...row } = entry
    db.recordJournal([
      { ...row, at: entry.at + shift, source: 'chat-finished', dedupeKey: 'finish:child' }
    ])
    relay.observe(db.listJournal({ source: 'chat-finished' })[0])
    await relay.flush()
    await relay.flush()
    expect(sent).toHaveLength(1)
    expect(relay.pending()).toBe(false)
  })

  it.each([
    [
      'the same words with another next step',
      ['DONE · T5 is merged'],
      ['Checks passed.\nNext: Deploy to staging.', 'Checks passed.\nNext: Deploy to production.']
    ],
    [
      'a block that only starts like the one it sent',
      ['BLOCKED · T5: no access to host-a2'],
      ['BLOCKED · T5: no access to host-a', 'BLOCKED · T5: no access to host-a']
    ],
    [
      'a block that came back after a recovery',
      ['BLOCKED · T5: no access', 'DONE · T5: the access is back'],
      ['BLOCKED · T5: no access', 'BLOCKED · T5: no access']
    ]
  ])('never holds back news: %s', async (_name, own, closings) => {
    const { db, threads, relay, start, sent, later } = setup()
    await start()
    const child = { sessionId: 'child' }
    const { entry } = await threads.report(child, { done: 'Started on T5' })
    await relay.flush()
    for (const text of own) {
      await threads.send(child, { address: 'parent', text })
    }
    const { id: _id, ...row } = entry
    closings.forEach((body, index) => {
      const source = index ? 'chat-finished' : 'chat-report'
      const at = entry.at + 100 + index * 20_000
      db.recordJournal([{ ...row, at, source, title: body, body, dedupeKey: `closing:${index}` }])
    })
    later(30_000)
    relay.observe(db.listJournal({ sessionId: 'child', kind: 'chat.report', limit: 1 })[0])
    await relay.flush()
    expect(sent).toHaveLength(2)
  })

  it.each([
    ['the hook’s row after the finished-chat row', 'chat-finished', 'chat-report'],
    ['the finished-chat row after the hook’s row', 'chat-report', 'chat-finished']
  ])(
    'a done of the previous turn does not hide the next report: %s',
    async (_name, first, second) => {
      const { db, threads, relay, start, sent, later } = setup()
      await start()
      const child = { sessionId: 'child' }
      const { entry } = await threads.report(child, { done: 'Started on T5' })
      await relay.flush()
      await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
      const { id: _id, ...row } = entry
      const leaves = (source: string, words: string, at: number) =>
        db.recordJournal([
          { ...row, at, source, title: words, body: `Done: ${words}`, dedupeKey: `turn:${at}` }
        ])
      // The same long opening on purpose: only the end says what is new.
      const opening = 'The branch is merged and deployed, all of its tests pass on'
      leaves(first, `${opening} staging.`, entry.at + 1_000)
      leaves(second, `${opening} production, it runs on host-a.`, entry.at + 21_000)
      later(30_000)
      const answer = db.listJournal({ sessionId: 'child', kind: 'chat.report', limit: 1 })[0]
      relay.observe(answer)
      await relay.flush()
      expect(sent.map((x) => x.prompt.includes('it runs on host-a'))).toEqual([false, true])
    }
  )

  it('knows the two rows of one turn when one of them lost the marks', async () => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
    const { entry } = await threads.report(child, {
      done: 'The branch `w-t5` is **merged**, all of its tests pass. Nothing is left.'
    })
    const { id: _id, ...row } = entry
    db.recordJournal([
      {
        ...row,
        at: entry.at + 1,
        title: 'The branch w-t5 is merged, all of its tests pass.',
        body: 'The branch w-t5 is merged, all of its tests pass.',
        source: 'chat-finished',
        dedupeKey: 'finish:child'
      }
    ])
    relay.observe(db.listJournal({ source: 'chat-finished' })[0])
    await relay.flush()
    await relay.flush()
    expect(sent).toEqual([])
    expect(relay.pending()).toBe(false)
  })

  it.each([
    [
      'the next step only the hook’s row names',
      'DONE · T5 is merged',
      'The branch is merged.',
      'Deploy it'
    ],
    [
      'the block it sent, word for word',
      'BLOCKED · T5: no host',
      'BLOCKED · T5: no host',
      undefined
    ],
    [
      'a request without a status word',
      'Waiting for your approval to ship.',
      'Waiting for your approval to ship.',
      undefined
    ]
  ])('is quiet about what the Lead has already: %s', async (_name, own, done, next) => {
    const { db, threads, relay, start, sent } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: own })
    const { entry } = await threads.report(child, { done, next })
    const { id: _id, ...row } = entry
    const finish = { ...row, at: entry.at + 1, title: done, body: done }
    db.recordJournal([{ ...finish, source: 'chat-finished', dedupeKey: 'finish:child' }])
    relay.observe(db.listJournal({ source: 'chat-finished' })[0])
    await relay.flush()
    await relay.flush()
    expect(sent).toEqual([])
    expect(relay.pending()).toBe(false)
  })

  it('tells the new Lead what only the old one was told', async () => {
    const { db, threads, start, sent, deps } = setup()
    await start()
    const child = { sessionId: 'child' }
    await threads.send(child, { address: 'parent', text: 'DONE · T5 is merged' })
    await threads.report(child, { done: 'The branch is merged.' })
    threads.handoff('parent', 'next')
    await createHqParentReports({
      ...deps,
      openTabs: () => new Set(['next']),
      scope: async ({ sessionId }) =>
        sessionId === 'next'
          ? { kind: 'overview', sessionId, worktreeId: 'hq' }
          : deps.scope({ sessionId })
    }).flush()
    expect(sent.map((x) => x.to)).toEqual(['next'])
    expect(db.listJournal({ kind: 'chat.message', sessionId: 'next' })).toHaveLength(1)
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
    const { entry } = await threads.report({ sessionId: 'child' }, { done: 'Ready' })
    const retry = createHqParentReports({ ...deps, now: () => entry.at + 86_400_000 })
    await retry.flush()
    await retry.flush()
    expect(retry.pending()).toBe(false)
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
