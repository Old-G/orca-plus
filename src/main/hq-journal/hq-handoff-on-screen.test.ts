// Custom build (handoff-on-screen, T24): the one place every handoff passes asks the window once, and a
// chat nobody sees asks for nothing.
import { afterEach, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqHandOff } from './hq-journal-handoff'
import { showHandoffSuccessor } from './hq-handoff-on-screen'

const db = new PulseDb(':memory:')
afterEach(() => db.close())

it('asks the window for the new chat once, and only for a chat on screen', () => {
  const session = {
    address: null,
    agent: null,
    worktreeId: 'wt-acme',
    workspace: 'acme',
    project: 'acme-api',
    state: 'working' as const,
    contextPct: null,
    parentSessionId: null,
    taskRef: null,
    at: 1
  }
  db.noteSessions([
    { ...session, sessionId: 'seen' },
    { ...session, sessionId: 'unseen' }
  ])
  const show = vi.fn(async () => undefined)
  const deps = {
    enabled: () => true,
    now: () => 2,
    pulse: {
      record: (inputs: Parameters<PulseDb['recordJournal']>[0]) => db.recordJournal(inputs),
      list: (query: Parameters<PulseDb['listJournal']>[0]) => db.listJournal(query),
      getSession: (id: string) => db.getSession(id),
      noteSessions: (inputs: Parameters<PulseDb['noteSessions']>[0]) => db.noteSessions(inputs)
    },
    onHandoff: (from: string, to: string) =>
      showHandoffSuccessor(
        { shown: (id) => id === 'seen', worktreeOf: () => 'wt-acme', show },
        from,
        to
      )
  } as unknown as Parameters<typeof hqHandOff>[0]
  expect(hqHandOff(deps, 'seen', 'next')).toBe(true)
  expect(hqHandOff(deps, 'seen', 'next')).toBe(true)
  expect(hqHandOff(deps, 'unseen', 'other')).toBe(true)
  expect(show.mock.calls).toEqual([['wt-acme', 'next', 'seen']])
})
