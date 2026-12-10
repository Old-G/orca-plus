import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { PULSE_HANDLERS } from './pulse'

// Made-up people, not real data.
const people = [
  { id: 'p-ann', name: 'Ann', slackUserId: 'U1', clickupUserId: null, role: 'PM', notes: null },
  { id: 'p-anna', name: 'Anna', slackUserId: null, clickupUserId: null, role: null, notes: null },
  { id: 'p-bob', name: 'Bob', slackUserId: null, clickupUserId: null, role: null, notes: null }
].map((p) => ({ ...p, createdAt: 1, updatedAt: 1 }))

type Calls = { method: string; params: unknown }[]

function run(
  command: string,
  flags: Record<string, string | boolean>,
  replies: Record<string, unknown> = {}
): { done: Promise<void>; calls: Calls; printed: string[] } {
  const calls: Calls = []
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    printed.push(String(line))
  })
  const call = vi.fn(async (method: string, params?: unknown) => {
    calls.push({ method, params })
    const reply =
      method in replies ? replies[method] : method === 'pulse.listPeople' ? people : { id: 'x' }
    return { id: 'r', ok: true, result: reply }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only use client.call.
  const client = { call } as unknown as RuntimeClient
  const ctx: HandlerContext = {
    flags: new Map(Object.entries(flags)),
    client,
    cwd: '/tmp',
    json: false,
    rawArgs: []
  }
  return { done: PULSE_HANDLERS[command](ctx), calls, printed }
}

const paramsOf = (calls: Calls, method: string) => calls.find((c) => c.method === method)?.params

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca pulse wait --next', () => {
  it('sends the next step on add and clears it with none on update', async () => {
    const add = run('pulse wait add', {
      direction: 'on-them',
      title: 'Signed contract',
      next: 'Run the post-check, then close the row'
    })
    await add.done
    expect(paramsOf(add.calls, 'pulse.addWaiting')).toMatchObject({
      nextAction: 'Run the post-check, then close the row'
    })
    const set = run('pulse wait update', { id: 'w1', next: 'Merge the MR' })
    await set.done
    expect(paramsOf(set.calls, 'pulse.updateWaiting')).toMatchObject({ nextAction: 'Merge the MR' })
    const clear = run('pulse wait update', { id: 'w1', next: 'none' })
    await clear.done
    expect(paramsOf(clear.calls, 'pulse.updateWaiting')).toMatchObject({ nextAction: null })
    const untouched = run('pulse wait update', { id: 'w1', title: 'New' })
    await untouched.done
    expect(paramsOf(untouched.calls, 'pulse.updateWaiting')).not.toHaveProperty('nextAction')
  })
})

describe('orca pulse wait add --wake', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('sends a chat address as the chat to wake, and a bare --wake as this chat', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'chat-self')
    const named = run('pulse wait add', { direction: 'on-them', title: 'x', wake: 'acme/orders' })
    await named.done
    expect(paramsOf(named.calls, 'pulse.addWaiting')).toMatchObject({ wake: 'acme/orders' })
    const own = run('pulse wait add', { direction: 'on-them', title: 'x', wake: true })
    await own.done
    expect(paramsOf(own.calls, 'pulse.addWaiting')).toMatchObject({ wake: 'chat-self' })
    const none = run('pulse wait add', { direction: 'on-them', title: 'x' })
    await none.done
    expect(Reflect.get(Object(paramsOf(none.calls, 'pulse.addWaiting')), 'wake')).toBeUndefined()
  })

  it('refuses --wake self outside an Orca chat', async () => {
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    await expect(
      run('pulse wait add', { direction: 'on-them', title: 'x', wake: 'self' }).done
    ).rejects.toThrow(/--wake self/)
  })
})

describe('orca pulse wait add', () => {
  it('resolves --person by exact name and defaults the source to agent', async () => {
    const { done, calls } = run('pulse wait add', {
      direction: 'on-them',
      title: 'Contract',
      person: 'ann',
      due: '2026-10-01'
    })
    await done
    expect(paramsOf(calls, 'pulse.addWaiting')).toMatchObject({
      direction: 'on-them',
      title: 'Contract',
      personId: 'p-ann',
      source: 'agent',
      dueAt: Date.parse('2026-10-01')
    })
  })

  it('adds an unknown name as a new person', async () => {
    const { done, calls } = run(
      'pulse wait add',
      { direction: 'on-me', title: 'Review', person: 'Carol' },
      { 'pulse.upsertPerson': { id: 'p-carol', name: 'Carol' } }
    )
    await done
    expect(paramsOf(calls, 'pulse.upsertPerson')).toEqual({ name: 'Carol' })
    expect(paramsOf(calls, 'pulse.addWaiting')).toMatchObject({ personId: 'p-carol' })
  })

  it('refuses a name that matches several people, a missing direction and a bad date', async () => {
    await expect(
      run('pulse wait add', { direction: 'on-me', title: 't', person: 'an' }).done
    ).rejects.toThrow(/matches several people: Ann \(p-ann\), Anna \(p-anna\)/)
    await expect(run('pulse wait add', { title: 't' }).done).rejects.toThrow(/--direction/)
    await expect(
      run('pulse wait add', { direction: 'on-me', title: 't', due: 'soon' }).done
    ).rejects.toThrow(/--due/)
  })
})

describe('orca pulse wait list and resolve', () => {
  it('lists open waitings by default and all with --status all', async () => {
    const open = run('pulse wait list', {}, { 'pulse.listWaitings': [] })
    await open.done
    expect(paramsOf(open.calls, 'pulse.listWaitings')).toMatchObject({ status: 'open' })
    expect(open.printed).toEqual(['No waitings.'])
    const all = run('pulse wait list', { status: 'all' }, { 'pulse.listWaitings': [] })
    await all.done
    expect(paramsOf(all.calls, 'pulse.listWaitings')).toMatchObject({ status: undefined })
  })

  it('cancels with --cancel', async () => {
    const { done, calls } = run('pulse wait resolve', { id: 'w1', cancel: true })
    await done
    expect(paramsOf(calls, 'pulse.closeWaiting')).toEqual({
      id: 'w1',
      status: 'cancelled',
      resolution: undefined
    })
  })
})

describe('orca pulse draft', () => {
  beforeEach(() => {
    vi.stubEnv('CLAUDECODE', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('sends a Claude chat back to its own tools, so the owner approves in that chat', async () => {
    vi.stubEnv('CLAUDECODE', '1')
    const { done, calls } = run('pulse draft add', { kind: 'message', body: 'Hi Bob' })
    await expect(done).rejects.toThrow(/Send it from this chat with the Slack or ClickUp tool/)
    expect(calls).toEqual([])
  })

  it('says when a draft with that fingerprint already exists', async () => {
    const { done, printed } = run(
      'pulse draft add',
      { kind: 'clickup-task', body: 'Fix login', fingerprint: 'f1' },
      { 'pulse.addDraft': { created: false, record: { id: 'd1', status: 'rejected' } } }
    )
    await done
    expect(printed).toEqual(['Draft d1 already exists (rejected); nothing added.'])
  })

  it('refuses an unknown kind', async () => {
    await expect(run('pulse draft add', { kind: 'email', body: 'x' }).done).rejects.toThrow(
      /--kind must be one of/
    )
  })
})

describe('orca pulse review reply', () => {
  it('hands the draft to HQ’s card for the task', async () => {
    const { done, calls, printed } = run(
      'pulse review reply',
      { task: 't1', reply: 'Это to do.', summary: 'Просят шаги' },
      { 'hqProjects.replyClickUpReview': { ok: true } }
    )
    await done
    expect(paramsOf(calls, 'hqProjects.replyClickUpReview')).toEqual({
      taskId: 't1',
      reply: 'Это to do.',
      summary: 'Просят шаги'
    })
    expect(printed).toEqual(['The draft is on its HQ card; the owner sends it.'])
  })

  it('fails loudly when HQ has no review for the task', async () => {
    const { done } = run(
      'pulse review reply',
      { task: 't1', reply: 'x' },
      { 'hqProjects.replyClickUpReview': { ok: false, error: 'HQ has no review open' } }
    )
    await expect(done).rejects.toThrow('HQ has no review open')
  })
})

describe('orca pulse person show', () => {
  it('shows the person with only their decisions', async () => {
    const { done, printed } = run(
      'pulse person show',
      { person: 'Bob' },
      {
        'pulse.listWaitings': [],
        'pulse.listDecisions': [
          { id: 'd1', title: 'Hire', personId: 'p-bob', decidedAt: Date.parse('2026-09-01') },
          { id: 'd2', title: 'Other', personId: 'p-ann', decidedAt: Date.parse('2026-09-02') }
        ]
      }
    )
    await done
    const text = printed.join('\n')
    expect(text).toContain('Bob  p-bob')
    expect(text).toContain('2026-09-01 Hire')
    expect(text).not.toContain('Other')
  })

  it('never creates a person', async () => {
    const { done, calls } = run('pulse person show', { person: 'Zed' })
    await expect(done).rejects.toThrow(/No person matches "Zed"/)
    expect(calls.some((c) => c.method === 'pulse.upsertPerson')).toBe(false)
  })
})

describe('orca pulse decision list', () => {
  const decision = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
    id,
    kind: 'approval',
    title,
    body: null,
    outcome: 'approved',
    project: null,
    personId: null,
    draftId: null,
    source: 'outgoing-approval',
    decidedAt: Date.UTC(2026, 9, 17, 12),
    mirroredPath: null,
    sentContext: null,
    ...extra
  })
  const decisions = [
    decision('d1', 'Slack → C1', {
      body: 'Refund window stays 30 days',
      sentContext: {
        targetName: '#support',
        taskName: 'Refund policy',
        ref: 'ab12cd',
        project: 'shop'
      }
    }),
    decision('d2', 'ClickUp → DEV-1', { body: 'Unrelated note' })
  ]

  it('reads deep and keeps decisions matching every word, wherever it appears', async () => {
    const { done, calls, printed } = run(
      'pulse decision list',
      { query: 'refund SUPPORT' },
      { 'pulse.listDecisions': decisions }
    )
    await done
    expect(paramsOf(calls, 'pulse.listDecisions')).toEqual({ limit: 2000 })
    expect(printed.join('\n')).toContain('→ #support · Refund policy · shop · ref ab12cd  d1')
    expect(printed.join('\n')).not.toContain('d2')
  })

  it('says so when nothing matches and refuses a bad limit', async () => {
    const empty = run(
      'pulse decision list',
      { query: 'nothing' },
      { 'pulse.listDecisions': decisions }
    )
    await empty.done
    expect(empty.printed).toEqual(['No decisions match.'])
    await expect(run('pulse decision list', { limit: '0' }).done).rejects.toThrow('--limit')
  })
})

describe('orca pulse — people found by an HQ alias', () => {
  const withAlias = [
    ...people,
    {
      id: 'p-zed',
      name: 'Zed Park',
      slackUserId: null,
      clickupUserId: null,
      role: null,
      notes: null,
      aliases: ['Zed Parker'],
      createdAt: 1,
      updatedAt: 1
    }
  ]

  it('wait add takes the person with that alias and creates nobody', async () => {
    const add = run(
      'pulse wait add',
      { direction: 'on-them', title: 'Contract', person: 'Zed Parker' },
      { 'pulse.listPeople': withAlias }
    )
    await add.done
    expect(paramsOf(add.calls, 'pulse.addWaiting')).toMatchObject({ personId: 'p-zed' })
    expect(add.calls.some((c) => c.method === 'pulse.upsertPerson')).toBe(false)
  })

  it('person show finds them by alias', async () => {
    const show = run(
      'pulse person show',
      { person: 'zed parker' },
      { 'pulse.listPeople': withAlias, 'pulse.listDecisions': [], 'pulse.listWaitings': [] }
    )
    await show.done
    expect(paramsOf(show.calls, 'pulse.listWaitings')).toMatchObject({ personId: 'p-zed' })
  })

  it('two people with the same alias stay ambiguous', async () => {
    const twin = { ...withAlias[3], id: 'p-twin', name: 'Twin' }
    const show = run(
      'pulse person show',
      { person: 'Zed Parker' },
      { 'pulse.listPeople': [...withAlias, twin] }
    )
    await expect(show.done).rejects.toThrow(/several people/)
  })
})

describe('orca pulse work', () => {
  const card = (key: string, state: 'going' | 'waiting' | 'done') => ({
    key,
    title: `Acme ${key}`,
    planPath: `/runs/${key}.md`,
    goal: { text: 'ship it', source: 'lead', link: null },
    state,
    stateWhy: 'why',
    chats: [],
    rows: [{ id: 'T1', status: 'DONE', done: true }],
    waitingOn: [{ waitingId: 'w1', person: 'Ann', title: 'Contract', since: 1_800_000_000_000 }],
    decided: ['base branch custom'],
    saidTo: [],
    ownerDid: []
  })
  const cards = [card('a', 'going'), card('b', 'done'), card('c', 'waiting')]
  const replies = { 'pulse.listWorks': cards, 'pulse.getWork': cards[2] }

  it('lists works without the finished ones, and all of them on request', async () => {
    const open = run('pulse work list', {}, replies)
    await open.done
    expect(open.printed.join('\n')).toContain('a  [going]')
    expect(open.printed.join('\n')).not.toContain('[done]')
    const all = run('pulse work list', { state: 'all' }, replies)
    await all.done
    expect(all.printed.join('\n')).toContain('b  [done]')
    const waiting = run('pulse work list', { state: 'waiting' }, replies)
    await waiting.done
    expect(waiting.printed.join('\n')).toBe('c  [waiting]  Acme c — why')
  })

  it('shows one work by key and fails on an unknown key', async () => {
    const show = run('pulse work show', { key: 'c' }, replies)
    await show.done
    const text = show.printed.join('\n')
    expect(text).toContain('Acme c  c')
    expect(text).toContain('[x] T1 — DONE')
    expect(text).toMatch(/Ann — Contract \(since \d{4}-\d{2}-\d{2}\)/)
    await expect(
      run('pulse work show', { key: 'zzz' }, { 'pulse.getWork': null }).done
    ).rejects.toThrow('No work with key "zzz"')
  })
})
