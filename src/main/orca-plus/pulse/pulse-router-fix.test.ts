import { afterEach, describe, expect, it } from 'vitest'
import { appendMarkEvent, chatEventsOf } from './pulse-chat-events'
import { PulseCore } from './pulse-core'
import { logRoute } from './pulse-router-graph'
import { logChoice } from './pulse-router-outcomes'
import { routeFixChatEvent } from './pulse-router-fix'
import { recordRouterRefusal, recordRouterSend } from './pulse-router-sends'
import { noteSessions } from './pulse-sessions'

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 1_000 })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
const KEY = 'slack:C0ACME:1700000000.000300'
const route = (c: PulseCore, target = 'S1', how = 'crumb'): void =>
  logRoute(c, {
    key: KEY,
    at: 60,
    how,
    target,
    top: [target, 'S9'],
    auto: false,
    mark: 'intake'
  })
const fixes = (c: PulseCore, chat: string) =>
  chatEventsOf(c, chat).filter((e) => e.kind === 'route_fix')

describe('route_fix: «Wrong chat» as a lesson (router v4 T5)', () => {
  it('a pick other than the offered chat leaves the chats and a gold line', () => {
    const c = core()
    route(c)
    logChoice(c, KEY, 'S2', 70)
    const [fix] = fixes(c, 'S2')
    expect(fix).toMatchObject({ sessionId: 'S2', otherSessionId: 'S1', ref: KEY })
    const detail = fix.detail as { was: string; chosen: string; gold: Record<string, unknown> }
    expect(detail).toMatchObject({ was: 'S1', offered: 'S1', chosen: 'S2' })
    expect(detail.gold).toMatchObject({
      key: KEY,
      channel: 'C0ACME',
      ts: '1700000000.000300',
      logged: { how: 'crumb', target: 'S1', top: ['S1', 'S9'], outcome: 'other' },
      gold: 'S2',
      goldChat: 'S2',
      label: 'corrected',
      not: []
    })
  })

  it('a reply the ledger never kept takes its author and thread from the 👾 event (Codex 08.12)', () => {
    const c = core()
    appendMarkEvent(
      c,
      KEY,
      55,
      { mark: 'intake', authorId: 'U1', author: 'Ann', msgAt: 50, text: 'see DEV-1' },
      '1700000000.000100'
    )
    route(c)
    logChoice(c, KEY, 'S2', 70)
    const [fix] = fixes(c, 'S2')
    expect((fix.detail as { gold: Record<string, unknown> }).gold).toMatchObject({
      conv: null,
      threadTs: '1700000000.000100',
      authorId: 'U1',
      msgAt: 50
    })
  })

  it('a chat opened after the mark is the answer «new»', () => {
    const c = core()
    route(c)
    noteSessions(c, [
      {
        sessionId: 'S7',
        state: 'working',
        at: 500,
        address: null,
        agent: null,
        worktreeId: null,
        workspace: 'w',
        project: null,
        contextPct: null,
        parentSessionId: null,
        taskRef: null
      }
    ])
    logChoice(c, KEY, 'S7', 600)
    const detail = fixes(c, 'S7')[0]?.detail as { gold: Record<string, unknown> }
    expect(detail.gold).toMatchObject({ gold: 'new', goldChat: 'S7', label: 'corrected-new' })
  })

  it('the offered chat, the router’s own start and an unlogged mark are no fix', () => {
    const same = core()
    route(same)
    logChoice(same, KEY, 'S1', 70)
    expect(fixes(same, 'S1')).toEqual([])
    const own = core()
    route(own, 'S1')
    logChoice(own, KEY, 'S5', 70, 'router')
    expect(fixes(own, 'S5')).toEqual([])
    const none = core()
    logChoice(none, KEY, 'S2', 70)
    expect(fixes(none, 'S2')).toEqual([])
  })

  it('after a «not mine» A→B the card is B’s: keeping B is no fix, moving it records B', () => {
    const kept = core()
    route(kept)
    recordRouterSend(kept, KEY, 'S1', 61)
    recordRouterRefusal(kept, KEY, 'S1', 62, 'not-mine')
    recordRouterSend(kept, KEY, 'S3', 63)
    logChoice(kept, KEY, 'S3', 70)
    expect(fixes(kept, 'S3')).toEqual([])
    const moved = core()
    route(moved)
    recordRouterSend(moved, KEY, 'S1', 61)
    recordRouterRefusal(moved, KEY, 'S1', 62, 'not-mine')
    recordRouterSend(moved, KEY, 'S3', 63)
    logChoice(moved, KEY, 'S4', 70)
    const [fix] = fixes(moved, 'S4')
    expect(fix).toMatchObject({ otherSessionId: 'S3' })
    const detail = fix.detail as { was: string; offered: string; gold: Record<string, unknown> }
    expect(detail).toMatchObject({ was: 'S3', offered: 'S1' })
    expect(detail.gold).toMatchObject({ gold: 'S4', not: ['S1'] })
  })

  it('a 🆕 is recorded but gives no gold line', () => {
    const c = core()
    route(c, 'new', 'new-mark')
    logChoice(c, KEY, 'S2', 70)
    const detail = fixes(c, 'S2')[0]?.detail as { gold: unknown }
    expect(detail.gold).toBeNull()
  })

  it('a retried «Wrong chat» to the same chat is one fix', () => {
    const c = core()
    route(c)
    logChoice(c, KEY, 'S2', 70)
    routeFixChatEvent(c, { key: KEY, offered: 'S1', chosen: 'S2', at: 90 })
    expect(fixes(c, 'S2')).toHaveLength(1)
  })
})
