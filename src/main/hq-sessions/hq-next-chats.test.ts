// Custom build (T29 23.12): over a real journal, a chat's next one is found whoever launched it, also after
// their Lead changed, and the earlier chat is looked at once the next one works.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { createHqNextChats, HQ_NEXT_CHAT_LOOK_MS, type HqNextChats } from './hq-next-chats'

let db: PulseDb
let next: HqNextChats
let looked: string[]

beforeEach(() => {
  vi.useFakeTimers()
  db = new PulseDb(':memory:')
  looked = []
  next = createHqNextChats({
    launchedBy: (id) =>
      db.chats.recordedLaunches().find((link) => link.sessionId === id)?.parentSessionId ?? null,
    addressOf: (id) => db.getSession(id)?.address ?? null,
    onThread: (address) => db.listSessionsByAddress(address).map((s) => s.sessionId),
    liveSessionOf: (id) => db.chats.liveSessionOf(id),
    look: (id) => looked.push(id)
  })
})
afterEach(() => {
  next.dispose()
  db.close()
  vi.useRealTimers()
})

function launched(sessionId: string, address: string, by: string, at: number): void {
  db.noteSessions([
    {
      sessionId,
      address,
      agent: 'claude',
      worktreeId: 'tree',
      workspace: 'room',
      project: 'acme',
      state: 'working',
      contextPct: null,
      taskRef: null,
      parentSessionId: null,
      at
    }
  ])
  db.chats.link({ sessionId, parentSessionId: by, via: 'launch', at })
}

it('looks at the earlier chat of the chain, whoever launched the next one', () => {
  launched('lead', 'acme/lead-app', 'none', 5)
  launched('one', 'acme/w-export', 'lead', 10)
  next.started('two')
  // The link lands after the first status event.
  launched('two', 'acme/w-export-2', 'lead', 20)
  expect(next.wentOn('one')).toBe(false)
  vi.advanceTimersByTime(HQ_NEXT_CHAT_LOOK_MS)
  expect(looked).toEqual(['one'])
  expect(next.wentOn('one')).toBe(true)
  expect(next.wentOn('two')).toBe(false)
})

it('a move to another Lead keeps who launched a chat and when', () => {
  launched('one', 'acme/w-export', 'lead', 10)
  launched('two', 'acme/w-export-2', 'one', 20)
  const before = db.chats.recordedLaunches()
  db.chats.moveLead({
    chat: 'acme/w-export',
    sessionId: 'one',
    fromLead: 'lead',
    toLead: 'lead2',
    toSessionId: 'lead2',
    at: 60
  })
  expect(db.chats.launchLinks().find((link) => link.sessionId === 'one')?.at).toBe(60)
  expect(db.chats.recordedLaunches()).toEqual(before)
})
