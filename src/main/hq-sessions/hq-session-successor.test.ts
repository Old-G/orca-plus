// Custom build (hq-chain-parent, C5 30.11): chat 2 of a chain has no launch link of its own — only a message
// from the Lead. Its DONE plan row must still close it (T6: the tab stayed open because launchOf was null).
import { describe, expect, it } from 'vitest'
import type { HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { decideHqChatCleanup } from './hq-session-cleanup'

const MIN = 60_000
const T0 = new Date(2026, 10, 30, 11, 5).getTime()
const note = {
  agent: 'claude',
  worktreeId: null,
  workspace: 'w',
  project: 'acme',
  state: 'done' as const,
  contextPct: null,
  taskRef: null,
  at: 1
}

function live(sessionId: string): HqLiveSession {
  return {
    sessionId,
    address: `acme/${sessionId}`,
    project: 'acme',
    workspace: 'w',
    worktreeId: 'r::/w/t6',
    name: sessionId,
    state: 'done',
    midTurn: false,
    lastActivityAt: T0 - 2 * MIN,
    contextPct: 40,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker'
  }
}

function decide(parentOfTwo: string | null): string[] {
  const db = new PulseDb(':memory:')
  db.noteSessions([
    { ...note, sessionId: 'lead', address: 'acme/lead', parentSessionId: null },
    { ...note, sessionId: 'one', address: 'acme/t6', parentSessionId: null },
    { ...note, sessionId: 'two', address: 'acme/t6', parentSessionId: parentOfTwo }
  ])
  db.chats.link({ sessionId: 'one', parentSessionId: 'lead', via: 'launch', at: 2 })
  // The Lead only sent chat 2 a message: a send link, no launch link.
  db.chats.link({ sessionId: 'two', parentSessionId: 'lead', via: 'send', at: 3 })
  const launches = new Map(
    db.chats.launchLinks().map((row) => [row.sessionId, { by: row.parentSessionId, at: row.at }])
  )
  const actions = decideHqChatCleanup({
    sessions: [live('two')],
    onRow: new Set(['two']),
    doneRow: new Set(['two']),
    launch: (sessionId) => launches.get(sessionId) ?? null,
    hasReport: () => true,
    now: T0
  })
  db.close()
  return actions.map((action) => `${action.sessionId}:${action.reason}`)
}

describe('a continuation chat without a launch link of its own (C5)', () => {
  it('closes on its DONE plan row once it inherits the launch of the chat it continues', () => {
    expect(decide('one')).toEqual(['two:done'])
  })

  it('a chat with no chain behind it stays: nobody launched it', () => {
    expect(decide(null)).toEqual([])
  })
})
