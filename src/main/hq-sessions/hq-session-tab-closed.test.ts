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

  it('reads no tabs, or HQ+’s own close a moment ago, as no new close', () => {
    const { clock, closes, events } = setup()
    closes.read([tab('old'), tab('other')])
    closes.read([])
    expect(events.closesSince(0).size).toBe(0)
    events.append({ kind: 'close', at: clock.now, sessionId: 'old', dedupe: 'close:row' })
    clock.now += 60_000
    closes.read([tab('other')])
    expect(events.closesSince(0)).toEqual(new Map([['old', TODAY + HOUR]]))
  })
})
