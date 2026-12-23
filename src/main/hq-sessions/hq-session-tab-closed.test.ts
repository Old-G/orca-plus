import { afterEach, describe, expect, it } from 'vitest'
import { hqClosedActiveSince } from '../../shared/hq-sessions'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseChatEvents } from '../orca-plus/pulse/pulse-chat-events'
import { getSession, noteSessions } from '../orca-plus/pulse/pulse-sessions'
import { hqLiveSessions, type HqChatTab } from './hq-session-live'
import { hqTabCloses } from './hq-session-tab-closed'

const HOUR = 3_600_000
const TODAY = 10 * 24 * HOUR
const tab = (sessionId: string): HqChatTab => ({
  sessionId,
  worktreeId: 'r::/w/app',
  lastFocusedAt: null,
  focused: false
})

describe('T21: a tab closed by hand', () => {
  let core: PulseCore
  afterEach(() => core.close())

  function setup() {
    const clock = { now: TODAY + HOUR }
    core = new PulseCore(':memory:', { now: () => clock.now, newId: () => 'id' })
    // It last spoke three days ago, so the list of recent sessions does not hold it.
    noteSessions(core, [
      {
        sessionId: 'old',
        address: null,
        agent: 'claude',
        worktreeId: 'r::/w/app',
        workspace: 'acme',
        project: 'app',
        state: 'done',
        contextPct: null,
        parentSessionId: null,
        taskRef: null,
        at: TODAY - 72 * HOUR
      }
    ])
    const events = pulseChatEvents(() => core)
    const listed = (tabs: HqChatTab[]): string[] =>
      hqLiveSessions({
        sessions: [],
        stored: (sessionId) => getSession(core, sessionId),
        agents: [],
        tabs,
        asking: new Set(),
        contextPct: new Map(),
        name: () => null,
        placeOfWorktree: () => ({ project: null, workspace: '_unassigned' }),
        windowFocused: false,
        closes: events.closesSince(TODAY - 24 * HOUR),
        now: clock.now
      })
        .filter((chat) => hqClosedActiveSince(chat, TODAY))
        .map((chat) => chat.sessionId)
    return {
      clock,
      events,
      listed,
      closes: hqTabCloses(
        () => events,
        () => clock.now
      )
    }
  }

  it('a chat closed from its tab is listed', () => {
    const { clock, closes, events, listed } = setup()
    closes.read([tab('old'), tab('other')])
    expect(listed([tab('old'), tab('other')])).toEqual([])
    clock.now += HOUR
    closes.read([tab('other')])
    expect(events.closesSince(TODAY)).toEqual(new Map([['old', TODAY + 2 * HOUR]]))
    expect(listed([tab('other')])).toEqual(['old'])
  })

  it('keeps the time of a second close after a reopen', () => {
    const { clock, closes, events } = setup()
    closes.read([tab('old'), tab('other')])
    closes.read([tab('other')])
    clock.now += 60_000
    closes.read([tab('old'), tab('other')])
    clock.now += 60_000
    closes.read([tab('other')])
    expect(events.closesSince(0).get('old')).toBe(TODAY + HOUR + 120_000)
  })

  it.each([
    ['before the last read that saw the tab', 5_000, 60_000],
    ['after it', 60_000, 5_000]
  ])('keeps the time HQ+ wrote for its own close, written %s', (_when, toRead, toScan) => {
    const { clock, closes, events } = setup()
    closes.read([tab('old'), tab('other')])
    const early = toRead < toScan
    if (!early) {
      clock.now += toRead
    }
    const at = clock.now
    events.append({ kind: 'close', at, sessionId: 'old', dedupe: 'close:hq' })
    if (early) {
      clock.now += toRead
      closes.read([tab('old'), tab('other')])
    }
    clock.now += toScan
    closes.read([tab('other')])
    expect(events.closesSince(0).get('old')).toBe(at)
  })

  it('takes no tabs for a close only when it lasts, at the time it began', () => {
    const { clock, closes, events } = setup()
    closes.read([])
    closes.read([tab('old')])
    closes.read([])
    expect(events.closesSince(0).size).toBe(0)
    clock.now += 20_000
    closes.read([])
    expect(events.closesSince(0)).toEqual(new Map([['old', TODAY + HOUR]]))
  })

  it('logs a chat found closed after a restart, once per last activity', () => {
    const { clock, closes, events } = setup()
    const found = { sessionId: 'old', at: TODAY - 72 * HOUR + 1 }
    closes.note([found])
    clock.now += HOUR
    closes.note([found])
    expect(events.closesSince(0)).toEqual(new Map([['old', TODAY + HOUR]]))
  })
})
