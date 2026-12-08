import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { appendMarkEvent } from './pulse-chat-events'
import { bindChosenThread, bindSentMessage, logRoute } from './pulse-router-graph'
import { logChoice } from './pulse-router-outcomes'
import { routerExplain } from './pulse-router-explain'
import { formatHqRouteExplain, hqRouteExplainKey } from '../../../shared/hq-route-explain'

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => 'x' })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
function session(c: PulseCore, id: string, address: string, at: number): void {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, address, workspace, state, opened_at, last_activity_at)
       VALUES (?, ?, 'w', 'working', ?, ?)`
    )
    .run(id, address, at, at)
}
function message(c: PulseCore, root: string, ts: string, at: number, dir: 'in' | 'out'): void {
  c.db
    .prepare(
      `INSERT OR IGNORE INTO conversations (id, key, title, created_at, last_at) VALUES (?, ?, 'Talk', ?, ?)`
    )
    .run(`conv-${root}`, `slack:D1:${root}`, at, at)
  c.db
    .prepare(
      `INSERT INTO conversation_messages
         (conversation_id, ts, direction, author, author_id, text, reader, at, session_id, decision_id)
       VALUES (?, ?, ?, ?, ?, 'hello', 'test', ?, ?, ?)`
    )
    .run(
      `conv-${root}`,
      ts,
      dir,
      dir === 'in' ? 'Ann' : 'Bob',
      dir === 'in' ? 'U1' : null,
      at,
      dir === 'out' ? 'chat-a' : null,
      dir === 'out' ? 'd-1' : null
    )
}

describe('hqRouteExplainKey', () => {
  it('reads a Slack link, a router key, an intake key and a note', () => {
    expect(hqRouteExplainKey('https://acme.slack.com/archives/D1/p1796000000000100')).toBe(
      'slack:D1:1796000000.000100'
    )
    expect(hqRouteExplainKey('slack:C1:1796000000.000100')).toBe('slack:C1:1796000000.000100')
    expect(hqRouteExplainKey('hq-intake:C1:1796000000.000100')).toBe('slack:C1:1796000000.000100')
    expect(hqRouteExplainKey('note:3c612315-50af-41dc-a7ca-9fc29b86e545')).toBe(
      'slack:note:3c612315-50af-41dc-a7ca-9fc29b86e545'
    )
    expect(hqRouteExplainKey('hello')).toBeNull()
  })
})

describe('routerExplain', () => {
  it('chains the thread binding to the live chat, then the route and the owner’s answer', () => {
    const c = core()
    session(c, 'chat-a', 'acme/w-ann-task', 10)
    session(c, 'chat-b', 'acme/other', 10)
    message(c, '100.000001', '100.000001', 50, 'out')
    message(c, '100.000001', '200.000001', 200, 'in')
    bindSentMessage(c, {
      channel: 'D1',
      ts: '100.000001',
      threadTs: '100.000001',
      sender: 'chat-a',
      at: 50
    })
    logRoute(c, {
      key: 'slack:D1:200.000001',
      at: 210,
      how: 'crumb',
      target: 'chat-a',
      top: ['chat-a', 'chat-b'],
      auto: false
    })
    logChoice(c, 'slack:D1:200.000001', 'chat-b', 300)
    // The owner's answer binds the thread after the mark: not a signal the router had.
    bindChosenThread(c, { channel: 'D1', threadTs: '100.000001', chat: 'chat-b', at: 300 })

    const result = routerExplain(c, 'slack:D1:200.000001')
    expect(result.found).toBe(true)
    expect(result.conversation).toBe('slack:D1:100.000001')
    const thread = result.steps.find((step) => step.signal === 'thread')
    // The later choice is skipped; our approved message before the mark still binds the thread.
    expect(thread?.candidate).toBe('chat-a')
    expect(thread?.why).toContain('our approved message')
    expect(thread?.why).not.toContain('chat-b')
    expect(result.steps.find((step) => step.signal === 'crumb')?.candidate).toBe('chat-a')
    expect(result.logged?.how).toBe('crumb')
    expect(result.logged?.chosen).toBe('chat-b')
    expect(result.sameWork).toBe(false)

    const text = formatHqRouteExplain(result)
    expect(text).toContain('crumb    → acme/w-ann-task (chat-a)')
    expect(text).toContain('routed  crumb → acme/w-ann-task')
    expect(text).toContain('another work ✗')
  })

  it('a 👾 the ledger never kept: author and words from the mark event (Codex 08.12)', () => {
    const c = core()
    appendMarkEvent(
      c,
      'slack:C9:1.000002',
      55,
      { mark: 'intake', authorId: 'U1', author: 'Ann', msgAt: 50, text: 'see DEV-77' },
      null
    )
    const result = routerExplain(c, 'slack:C9:1.000002')
    expect(result).toMatchObject({ found: true, at: 50, author: 'Ann' })
    expect(result.steps.map((step) => step.signal)).toContain('ref')
  })

  it('a marked reply the ledger never kept still reads its thread’s binding by the mark’s root (Codex r2)', () => {
    const c = core()
    session(c, 'chat-a', 'acme/w-ann-task', 10)
    message(c, '100.000001', '100.000001', 50, 'out')
    bindSentMessage(c, {
      channel: 'D1',
      ts: '100.000001',
      threadTs: '100.000001',
      sender: 'chat-a',
      at: 50
    })
    appendMarkEvent(
      c,
      'slack:D1:300.000001',
      305,
      { mark: 'intake', authorId: 'U1', author: 'Ann', msgAt: 300, text: 'ok' },
      '100.000001'
    )
    const result = routerExplain(c, 'slack:D1:300.000001')
    expect(result.conversation).toBe('slack:D1:100.000001')
    expect(result.steps.find((step) => step.signal === 'thread')?.candidate).toBe('chat-a')
  })

  it('says so when neither the router nor the ledger saw the message', () => {
    const result = routerExplain(core(), 'slack:C9:1.000001')
    expect(result.found).toBe(false)
    expect(formatHqRouteExplain(result)).toContain('never saw this message')
  })
})
