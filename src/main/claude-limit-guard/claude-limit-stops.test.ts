import { describe, expect, it, vi } from 'vitest'
import {
  createClaudeLimitStops,
  isClaudeAuthStopFrame,
  isClaudeLimitStopFrame
} from './claude-limit-stops'
import type { ClaudeNetworkStopsSaved } from './claude-network-stops'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeLimitStoppedAgent } from '../../shared/claude-limit-guard'

const PANE = 'tab-1:leaf-1'

function setup(
  active: { id: string | null } = { id: 'lh' },
  handedOff: (stop: ClaudeLimitStoppedAgent) => boolean = () => false,
  subscriptionOf: (sessionId: string) => string | null = () => null
) {
  let now = 1_000_000
  const resumeTerminal = vi.fn(async () => true)
  const resumeNativeChat = vi.fn(async () => true)
  const onChanged = vi.fn()
  const checkHandoff = vi.fn(async (stop: ClaudeLimitStoppedAgent) => handedOff(stop))
  const stops = createClaudeLimitStops({
    now: () => now,
    activeAccountId: () => active.id,
    resumeTerminal,
    resumeNativeChat,
    onChanged,
    checkHandoff,
    nativeChatSubscription: subscriptionOf
  })
  return {
    stops,
    resumeTerminal,
    resumeNativeChat,
    onChanged,
    checkHandoff,
    advance: (ms: number) => {
      now += ms
    }
  }
}

function usage(session: number, weekly = 10): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent: session, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: { usedPercent: weekly, windowMinutes: 10080, resetsAt: null, resetDescription: null },
    updatedAt: 0,
    error: null,
    status: 'ok'
  }
}

const limitStop = {
  paneKey: PANE,
  source: 'claude',
  worktreeId: 'repo::/wt',
  hookEventName: 'StopFailure',
  stopFailureError: 'rate_limit'
}

describe('claude limit stops', () => {
  it('records only lead-agent rate-limit stops from Claude hooks', () => {
    const { stops } = setup()
    stops.onHookStatus({ ...limitStop, stopFailureError: 'server_error' })
    stops.onHookStatus({ ...limitStop, toolAgentId: 'child' })
    stops.onHookStatus({ ...limitStop, isReplay: true })
    stops.onHookStatus({ ...limitStop, source: 'codex' })
    expect(stops.list()).toEqual([])
    stops.onHookStatus(limitStop)
    expect(stops.list()).toEqual([
      expect.objectContaining({
        kind: 'terminal',
        key: PANE,
        accountId: 'lh',
        worktreeId: 'repo::/wt'
      })
    ])
  })

  it('forgets a pane the user resumed by hand', () => {
    const { stops } = setup()
    stops.onHookStatus(limitStop)
    stops.onHookStatus({ paneKey: PANE, source: 'claude', hookEventName: 'UserPromptSubmit' })
    expect(stops.list()).toEqual([])
  })

  it('nudges only agents stopped on another account after a switch', async () => {
    const active: { id: string | null } = { id: 'lh' }
    const { stops, resumeTerminal, resumeNativeChat } = setup(active)
    stops.onHookStatus(limitStop)
    stops.onNativeFrame('session-1', 'repo::/wt', { type: 'assistant', error: 'rate_limit' })
    active.id = 'personal'
    stops.onHookStatus({ ...limitStop, paneKey: 'tab-2:leaf-1' })

    await stops.onAccountChanged('personal')

    expect(resumeTerminal).toHaveBeenCalledTimes(1)
    expect(resumeTerminal).toHaveBeenCalledWith(PANE)
    expect(resumeNativeChat).toHaveBeenCalledWith('session-1')
    expect(stops.list().map((stop) => stop.key)).toEqual(['tab-2:leaf-1'])
  })

  it('nudges agents on the same account once its usage drops, at most once per cooldown', async () => {
    const { stops, resumeTerminal, advance } = setup()
    stops.onHookStatus(limitStop)
    await stops.onActiveUsage('lh', usage(100))
    advance(2 * 60_000)
    await stops.onActiveUsage('lh', usage(95))
    expect(resumeTerminal).not.toHaveBeenCalled()

    await stops.onActiveUsage('lh', usage(3))
    expect(resumeTerminal).toHaveBeenCalledTimes(1)

    stops.onHookStatus(limitStop)
    advance(2 * 60_000)
    await stops.onActiveUsage('lh', usage(3))
    expect(resumeTerminal).toHaveBeenCalledTimes(1)
    advance(15 * 60_000)
    await stops.onActiveUsage('lh', usage(3))
    expect(resumeTerminal).toHaveBeenCalledTimes(2)
  })

  it('ignores usage readings for another account', async () => {
    const { stops, resumeTerminal, advance } = setup()
    stops.onHookStatus(limitStop)
    advance(2 * 60_000)
    await stops.onActiveUsage('personal', usage(3))
    expect(resumeTerminal).not.toHaveBeenCalled()
  })

  it('reads native-chat stops from assistant errors and 429 results, not subagents', () => {
    expect(isClaudeLimitStopFrame({ type: 'assistant', error: 'rate_limit' })).toBe(true)
    expect(isClaudeLimitStopFrame({ type: 'result', is_error: true, api_error_status: 429 })).toBe(
      true
    )
    expect(
      isClaudeLimitStopFrame({ type: 'assistant', error: 'rate_limit', parent_tool_use_id: 'tu' })
    ).toBe(false)
    expect(isClaudeLimitStopFrame({ type: 'assistant', error: 'server_error' })).toBe(false)
  })

  it('records the subscription a chat ran on and leaves it out of managed-account nudges', async () => {
    const active: { id: string | null } = { id: 'lh' }
    const { stops, resumeNativeChat } = setup(
      active,
      () => false,
      (sessionId) => (sessionId === 'on-work' ? 'work' : null)
    )
    stops.onNativeFrame('on-work', null, { type: 'assistant', error: 'rate_limit' })
    stops.onNativeFrame('on-base', null, { type: 'assistant', error: 'rate_limit' })
    expect(stops.list().map((stop) => [stop.key, stop.subscriptionId])).toEqual([
      ['on-work', 'work'],
      ['on-base', null]
    ])
    active.id = 'personal'
    await stops.onAccountChanged('personal')
    expect(resumeNativeChat.mock.calls).toEqual([['on-base']])
  })

  it('continues a chat whose child spawned on another account, though the stop names the selected one', async () => {
    const onOther = vi.fn(async (sessionId: string) => sessionId === 'spawned-elsewhere')
    const resumeNativeChat = vi.fn(async () => true)
    const stops = createClaudeLimitStops({
      now: () => 1_000_000,
      activeAccountId: () => 'lh',
      resumeTerminal: vi.fn(async () => true),
      resumeNativeChat,
      onChanged: vi.fn(),
      nativeChatOnOtherAccount: onOther
    })
    stops.onNativeFrame('spawned-elsewhere', null, { type: 'assistant', error: 'rate_limit' })
    stops.onNativeFrame('on-lh', null, { type: 'assistant', error: 'rate_limit' })

    await stops.onAccountChanged('lh')

    expect(resumeNativeChat.mock.calls).toEqual([['spawned-elsewhere']])
  })

  it("records a chat's stop on the account its child spends, not the one selected since", () => {
    const stops = createClaudeLimitStops({
      now: () => 1_000_000,
      activeAccountId: () => 'personal',
      resumeTerminal: vi.fn(async () => true),
      resumeNativeChat: vi.fn(async () => true),
      onChanged: vi.fn(),
      nativeChatAccountId: (sessionId) =>
        sessionId === 'on-lh' ? 'lh' : sessionId === 'on-base' ? null : undefined
    })
    stops.onNativeFrame('on-lh', null, { type: 'assistant', error: 'rate_limit' })
    stops.onNativeFrame('on-base', null, { type: 'assistant', error: 'rate_limit' })
    stops.onNativeFrame('unknown', null, { type: 'assistant', error: 'rate_limit' })
    expect(stops.list().map((stop) => [stop.key, stop.accountId])).toEqual([
      ['on-lh', 'lh'],
      ['on-base', null],
      ['unknown', 'personal']
    ])
  })

  it('forgets a native chat that produces output again', () => {
    const { stops, onChanged } = setup()
    stops.onNativeFrame('session-1', null, { type: 'assistant', error: 'rate_limit' })
    stops.onNativeFrame('session-1', null, {
      type: 'result',
      is_error: true,
      api_error_status: 429
    })
    expect(stops.list()).toHaveLength(1)
    stops.onNativeFrame('session-1', null, { type: 'assistant', message: {} })
    expect(stops.list()).toEqual([])
    expect(onChanged).toHaveBeenLastCalledWith([])
  })

  it('checks for a handoff as soon as a stop is recorded, with the session id', async () => {
    const { stops, checkHandoff } = setup()
    stops.onHookStatus({ ...limitStop, providerSession: { key: 'session_id', id: 'sess-1' } })
    stops.onNativeFrame('chat-1', 'repo::/wt', { type: 'assistant', error: 'rate_limit' })
    await Promise.resolve()
    expect(checkHandoff.mock.calls.map(([stop]) => [stop.kind, stop.sessionId])).toEqual([
      ['terminal', 'sess-1'],
      ['native-chat', 'chat-1']
    ])
  })

  it('never nudges a session whose stopped turn had handed off, and drops its stop', async () => {
    const active = { id: 'lh' }
    const { stops, resumeNativeChat, resumeTerminal } = setup(
      active,
      (stop) => stop.kind === 'native-chat'
    )
    stops.onNativeFrame('chat-1', 'repo::/wt', { type: 'assistant', error: 'rate_limit' })
    stops.onHookStatus(limitStop)
    active.id = 'personal'
    await stops.onAccountChanged('personal')
    expect(resumeNativeChat).not.toHaveBeenCalled()
    expect(resumeTerminal).toHaveBeenCalledWith(PANE)
    expect(stops.list()).toEqual([])
  })
})

describe('claude terminals on the account a switch left', () => {
  function paneSetup(move: () => Promise<'continued' | 'restarted' | 'stays'>) {
    const active = { id: 'old' }
    const pane: { account: string | undefined } = { account: 'old' }
    const resumeTerminal = vi.fn(async () => true)
    const moveTerminal = vi.fn(async (_paneKey: string) => move())
    const stops = createClaudeLimitStops({
      now: () => 1_000_000,
      activeAccountId: () => active.id,
      resumeTerminal,
      resumeNativeChat: vi.fn(async () => true),
      onChanged: vi.fn(),
      terminalAccountId: () => pane.account,
      moveTerminal
    })
    const switchTo = (id: string): Promise<void> => {
      active.id = id
      return stops.onAccountChanged(id)
    }
    return { stops, pane, active, resumeTerminal, moveTerminal, switchTo }
  }
  const authStop = { ...limitStop, stopFailureError: 'authentication_failed' }

  it('keeps a pane that could not move, without a nudge, until the next switch', async () => {
    let outcome: 'continued' | 'stays' = 'stays'
    const { stops, resumeTerminal, moveTerminal, switchTo } = paneSetup(async () => outcome)
    stops.onHookStatus(authStop)
    await switchTo('new')
    expect(moveTerminal).toHaveBeenCalledTimes(1)
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toEqual([expect.objectContaining({ key: PANE, accountId: 'old' })])

    outcome = 'continued'
    await switchTo('third')
    expect(moveTerminal).toHaveBeenCalledTimes(2)
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toEqual([])
  })

  it('records a refusal on the account the pane still runs on, not the selected one', () => {
    const { stops, active } = paneSetup(async () => 'stays')
    active.id = 'new'
    stops.onHookStatus(authStop)
    expect(stops.list()).toEqual([expect.objectContaining({ key: PANE, accountId: 'old' })])
  })

  it('nudges in place a pane already on the new account, or restarted there with no prompt', async () => {
    const { stops, pane, resumeTerminal, moveTerminal, switchTo } = paneSetup(
      async () => 'restarted'
    )
    stops.onHookStatus(authStop)
    pane.account = 'new'
    await switchTo('new')
    expect(moveTerminal).not.toHaveBeenCalled()
    expect(resumeTerminal).toHaveBeenCalledTimes(1)
    expect(stops.list()).toEqual([])

    stops.onHookStatus(authStop)
    await switchTo('third')
    expect(moveTerminal).toHaveBeenCalledTimes(1)
    expect(resumeTerminal).toHaveBeenCalledTimes(2)
  })

  it('keeps a sign-in stop whose pane account is unknown; a limit stop is nudged as before', async () => {
    const { stops, pane, resumeTerminal, switchTo } = paneSetup(async () => 'stays')
    pane.account = undefined
    stops.onHookStatus(authStop)
    stops.onHookStatus({ ...limitStop, paneKey: 'tab-2:leaf-1' })
    await switchTo('new')
    expect(resumeTerminal.mock.calls).toEqual([['tab-2:leaf-1']])
    expect(stops.list().map((stop) => stop.key)).toEqual([PANE])
  })

  it('a second switch during a move takes the pane on once the first gives up', async () => {
    const first = Promise.withResolvers<'stays'>()
    const outcomes = [first.promise, Promise.resolve('continued' as const)]
    const { stops, moveTerminal, switchTo } = paneSetup(() => outcomes.shift()!)
    stops.onHookStatus(authStop)
    const one = switchTo('new')
    const two = switchTo('third')
    await vi.waitFor(() => expect(moveTerminal).toHaveBeenCalledTimes(1))
    first.resolve('stays')
    await Promise.all([one, two])
    expect(moveTerminal).toHaveBeenCalledTimes(2)
    expect(stops.list()).toEqual([])
  })
})

describe('claude sign-in stops', () => {
  // Captured 29.09 (acme-hub): "Please run /login · API Error: 403 Request not allowed".
  const authFrame = {
    type: 'assistant',
    error: 'authentication_failed',
    isApiErrorMessage: true,
    parent_tool_use_id: null
  }

  it('recognizes a rejected sign-in, not a limit', () => {
    expect(isClaudeAuthStopFrame(authFrame)).toBe(true)
    expect(isClaudeLimitStopFrame(authFrame)).toBe(false)
    expect(isClaudeAuthStopFrame({ type: 'result', is_error: true, api_error_status: 403 })).toBe(
      true
    )
    expect(isClaudeAuthStopFrame({ type: 'result', is_error: true, api_error_status: 429 })).toBe(
      false
    )
    expect(isClaudeAuthStopFrame({ ...authFrame, parent_tool_use_id: 'tool-1' })).toBe(false)
  })

  it('records terminal and native-chat stops with the auth reason and raises the handoff check', async () => {
    const { stops, checkHandoff } = setup()
    stops.onHookStatus({ ...limitStop, stopFailureError: 'authentication_failed' })
    stops.onNativeFrame('chat-1', 'repo::/wt', authFrame)
    expect(stops.list()).toEqual([
      expect.objectContaining({ kind: 'terminal', key: PANE, reason: 'auth' }),
      expect.objectContaining({ kind: 'native-chat', key: 'chat-1', reason: 'auth' })
    ])
    await vi.waitFor(() => expect(checkHandoff).toHaveBeenCalledTimes(2))
  })

  it('is not lifted by usage readings, only by Continue or an account switch', async () => {
    const { stops, resumeTerminal, resumeNativeChat, advance } = setup()
    stops.onHookStatus({ ...limitStop, stopFailureError: 'authentication_failed' })
    advance(30 * 60_000)
    await stops.onActiveUsage('lh', usage(5))
    expect(resumeTerminal).not.toHaveBeenCalled()

    stops.onNativeFrame('chat-1', null, authFrame)
    expect(await stops.resumeAuthStops()).toBe(2)
    expect(resumeTerminal).toHaveBeenCalledWith(PANE)
    expect(resumeNativeChat).toHaveBeenCalledWith('chat-1')
    expect(stops.list()).toEqual([])
  })

  it('Continue leaves limit stops alone', async () => {
    const { stops, resumeTerminal } = setup()
    stops.onHookStatus(limitStop)
    expect(await stops.resumeAuthStops()).toBe(0)
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toHaveLength(1)
  })

  it('an account switch nudges sign-in stops too', async () => {
    const { stops, resumeNativeChat } = setup()
    stops.onNativeFrame('chat-1', null, authFrame)
    await stops.onAccountChanged('personal')
    expect(resumeNativeChat).toHaveBeenCalledWith('chat-1')
  })

  describe('network stops (claude-network-continue, auto-continue A10)', () => {
    const netFrame = {
      type: 'assistant',
      error: 'server_error',
      isApiErrorMessage: true,
      parent_tool_use_id: null
    }
    const workFrame = { type: 'assistant', parent_tool_use_id: null }

    function netSetup(enabled: { on: boolean } = { on: true }) {
      let now = 1_000_000
      const scheduled: number[] = []
      const resumeTerminal = vi.fn(async (_key: string, _prompt?: string) => true)
      const resumeNativeChat = vi.fn(async (_key: string, _prompt?: string) => true)
      const onChanged = vi.fn()
      const stops = createClaudeLimitStops({
        now: () => now,
        activeAccountId: () => 'lh',
        resumeTerminal,
        resumeNativeChat,
        onChanged,
        checkHandoff: async (stop) => stop.key === 'handed-off',
        networkContinueEnabled: () => enabled.on,
        scheduleNetworkTick: (ms) => scheduled.push(ms)
      })
      return {
        stops,
        resumeTerminal,
        resumeNativeChat,
        onChanged,
        scheduled,
        advance: (ms: number) => {
          now += ms
        }
      }
    }

    it('continues a cut chat after a pause, as Orca+, never as a limit card', async () => {
      const { stops, resumeNativeChat, onChanged, scheduled, advance } = netSetup()
      stops.onNativeFrame('chat-1', 'repo::/wt', netFrame)
      stops.onNativeFrame('chat-2', 'repo::/wt', { ...netFrame, parent_tool_use_id: 'sub' })
      expect(stops.list()).toEqual([])
      expect(onChanged).not.toHaveBeenCalled()
      expect(scheduled).toEqual([60_000])
      advance(59_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).not.toHaveBeenCalled()
      advance(1_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).toHaveBeenCalledTimes(1)
      expect(resumeNativeChat.mock.calls[0][0]).toBe('chat-1')
      expect(resumeNativeChat.mock.calls[0][1]).toMatch(/^Orca\+ · .*попытка 1 из 3/)
      // The stop is answered: a second tick sends nothing.
      await stops.onNetworkTick()
      expect(resumeNativeChat).toHaveBeenCalledTimes(1)
    })

    it('a usage reading no longer nudges; only the schedule does', async () => {
      const { stops, resumeNativeChat, advance } = netSetup()
      stops.onNativeFrame('chat-1', null, netFrame)
      advance(30_000)
      await stops.onActiveUsage('lh', usage(10))
      expect(resumeNativeChat).not.toHaveBeenCalled()
    })

    it('stops after 3 nudges in a row with growing pauses; output starts the count over', async () => {
      const { stops, resumeNativeChat, scheduled, advance } = netSetup()
      for (const pause of [60_000, 3 * 60_000, 10 * 60_000]) {
        stops.onNativeFrame('chat-1', null, netFrame)
        advance(pause)
        await stops.onNetworkTick()
      }
      expect(scheduled).toEqual([60_000, 180_000, 600_000])
      expect(resumeNativeChat.mock.calls.map((call) => call[1])).toEqual([
        expect.stringContaining('попытка 1 из 3'),
        expect.stringContaining('попытка 2 из 3'),
        expect.stringContaining('попытка 3 из 3')
      ])
      // A fourth stop in a row is left to the owner.
      stops.onNativeFrame('chat-1', null, netFrame)
      advance(60 * 60_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).toHaveBeenCalledTimes(3)
      expect(scheduled).toHaveLength(3)
      // The agent got through again: the next cut is a new incident.
      stops.onNativeFrame('chat-1', null, workFrame)
      stops.onNativeFrame('chat-1', null, netFrame)
      advance(60_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).toHaveBeenCalledTimes(4)
      expect(resumeNativeChat.mock.calls[3][1]).toContain('попытка 1 из 3')
    })

    it('off: nothing is recorded or sent; switched off while waiting drops the waiting stops', async () => {
      const enabled = { on: false }
      const { stops, resumeNativeChat, scheduled, advance } = netSetup(enabled)
      stops.onNativeFrame('chat-1', null, netFrame)
      expect(scheduled).toEqual([])
      enabled.on = true
      stops.onNativeFrame('chat-2', null, netFrame)
      enabled.on = false
      advance(60_000)
      await stops.onNetworkTick()
      enabled.on = true
      await stops.onNetworkTick()
      expect(resumeNativeChat).not.toHaveBeenCalled()
    })

    it('limit and auth stops are not network stops', async () => {
      const { stops, resumeNativeChat, scheduled, advance } = netSetup()
      stops.onNativeFrame('chat-1', null, {
        type: 'assistant',
        error: 'rate_limit',
        parent_tool_use_id: null
      })
      stops.onNativeFrame('chat-2', null, { type: 'result', is_error: true, api_error_status: 429 })
      stops.onNativeFrame('chat-3', null, {
        type: 'assistant',
        error: 'authentication_failed',
        parent_tool_use_id: null
      })
      expect(scheduled).toEqual([])
      advance(60 * 60_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).not.toHaveBeenCalled()
      expect(stops.list()).toHaveLength(3)
    })

    it('a nudge that throws spends its attempt and lets the next cut record afresh', async () => {
      const { stops, resumeNativeChat, scheduled, advance } = netSetup()
      resumeNativeChat.mockRejectedValueOnce(new Error('send failed'))
      stops.onNativeFrame('chat-1', null, netFrame)
      advance(60_000)
      await stops.onNetworkTick()
      stops.onNativeFrame('chat-1', null, netFrame)
      expect(scheduled).toEqual([60_000, 180_000])
      advance(3 * 60_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).toHaveBeenCalledTimes(2)
      expect(resumeNativeChat.mock.calls[1][1]).toContain('попытка 2 из 3')
    })

    it('never nudges a chat that handed off', async () => {
      const { stops, resumeNativeChat, advance } = netSetup()
      stops.onNativeFrame('handed-off', 'repo::/wt', netFrame)
      advance(60_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).not.toHaveBeenCalled()
    })

    it('drops the stop when the agent works again or the owner writes first; terminals too', async () => {
      const { stops, resumeNativeChat, resumeTerminal, advance } = netSetup()
      stops.onNativeFrame('chat-1', null, netFrame)
      stops.onNativeFrame('chat-1', null, workFrame)
      stops.onHookStatus({ ...limitStop, stopFailureError: 'server_error' })
      stops.onHookStatus({ ...limitStop, hookEventName: 'UserPromptSubmit' })
      stops.onHookStatus({ ...limitStop, paneKey: 'tab-2:leaf', stopFailureError: 'server_error' })
      advance(60_000)
      await stops.onNetworkTick()
      expect(resumeNativeChat).not.toHaveBeenCalled()
      expect(resumeTerminal).toHaveBeenCalledTimes(1)
      expect(resumeTerminal.mock.calls[0][0]).toBe('tab-2:leaf')
      expect(resumeTerminal.mock.calls[0][1]).toContain('попытка 1 из 3')
    })

    it("a terminal's own nudge prompt does not reset its count; a tool call does", async () => {
      const { stops, resumeTerminal, advance } = netSetup()
      const cut = { ...limitStop, stopFailureError: 'server_error' }
      stops.onHookStatus(cut)
      advance(60_000)
      await stops.onNetworkTick()
      stops.onHookStatus({ ...limitStop, hookEventName: 'UserPromptSubmit' })
      stops.onHookStatus(cut)
      advance(3 * 60_000)
      await stops.onNetworkTick()
      expect(resumeTerminal.mock.calls[1][1]).toContain('попытка 2 из 3')
      stops.onHookStatus({ ...limitStop, hookEventName: 'PostToolUse' })
      stops.onHookStatus(cut)
      advance(60_000)
      await stops.onNetworkTick()
      expect(resumeTerminal.mock.calls[2][1]).toContain('попытка 1 из 3')
    })

    describe('after the three nudges: waits for the link (NC1)', () => {
      const userFrame = {
        type: 'user',
        session_id: 's',
        uuid: 'u',
        parent_tool_use_id: null,
        message: { role: 'user', content: 'go on' }
      }
      const terminalCut = { ...limitStop, stopFailureError: 'server_error' }

      function linkSetup(saved: ClaudeNetworkStopsSaved | null = null) {
        let now = 1_000_000
        const enabled = { on: true }
        const link = { up: false }
        const file = { saved }
        const log: string[] = []
        const probes: number[] = []
        const scheduled: number[] = []
        const probe = vi.fn(async () => link.up)
        const checkHandoff = vi.fn(async () => false)
        const resumeTerminal = vi.fn(async (_key: string, _prompt?: string) => true)
        const resumeNativeChat = vi.fn(async (_key: string, _prompt?: string) => true)
        const stops = createClaudeLimitStops({
          now: () => now,
          activeAccountId: () => 'lh',
          resumeTerminal,
          resumeNativeChat,
          onChanged: () => {},
          checkHandoff,
          networkContinueEnabled: () => enabled.on,
          scheduleNetworkTick: (ms) => scheduled.push(ms),
          networkLink: { probe, scheduleProbe: (ms) => probes.push(ms) },
          networkStopsFile: {
            load: () => file.saved,
            save: (next) => {
              file.saved = structuredClone(next)
            }
          },
          log: (line) => log.push(line)
        })
        const cut = (key: string): void =>
          key === PANE ? stops.onHookStatus(terminalCut) : stops.onNativeFrame(key, null, netFrame)
        return {
          stops,
          enabled,
          link,
          file,
          log,
          probe,
          checkHandoff,
          probes,
          scheduled,
          resumeTerminal,
          resumeNativeChat,
          cut,
          advance: (ms: number) => {
            now += ms
          },
          /** Three nudges spent, cut a fourth time: the agents now wait for the link. */
          async exhaust(...keys: string[]) {
            for (const pause of [60_000, 3 * 60_000, 10 * 60_000]) {
              keys.forEach(cut)
              now += pause
              await stops.onNetworkTick()
            }
            keys.forEach(cut)
            resumeTerminal.mockClear()
            resumeNativeChat.mockClear()
          }
        }
      }

      it('an outage over an hour: no nudge while the link is down, exactly one once it is back', async () => {
        const t = linkSetup()
        await t.exhaust('chat-1')
        expect(t.log.filter((line) => line.includes('waiting for the link'))).toHaveLength(1)
        for (let minute = 0; minute < 90; minute += 1) {
          t.advance(60_000)
          await t.stops.onNetworkTick()
          await t.stops.onNetworkProbe()
        }
        expect(t.probe).toHaveBeenCalledTimes(90)
        expect(t.resumeNativeChat).not.toHaveBeenCalled()
        t.link.up = true
        await t.stops.onNetworkProbe()
        await t.stops.onNetworkProbe()
        expect(t.resumeNativeChat).toHaveBeenCalledTimes(1)
        expect(t.resumeNativeChat.mock.calls[0]).toEqual([
          'chat-1',
          expect.stringMatching(/^Orca\+ · связь с API вернулась/)
        ])
        expect(t.probe).toHaveBeenCalledTimes(91)
      })

      it('a terminal past its three nudges is left to the owner', async () => {
        const t = linkSetup()
        t.link.up = true
        await t.exhaust(PANE)
        expect(t.log.at(-1)).toContain('3 nudges used, left to the owner')
        expect(t.file.saved?.stops).toEqual([])
        await t.stops.onNetworkProbe()
        // A chat waiting beside it brings the probe, but never a nudge for the terminal.
        await t.exhaust('chat-1')
        t.cut(PANE)
        await t.stops.onNetworkProbe()
        expect(t.probe).toHaveBeenCalledTimes(1)
        expect(t.resumeNativeChat).toHaveBeenCalledTimes(1)
        expect(t.resumeTerminal).not.toHaveBeenCalled()
      })

      it('a terminal saved as waiting for the link does not wait after a restart', async () => {
        const id = `terminal:${PANE}`
        const stop: ClaudeLimitStoppedAgent = {
          kind: 'terminal',
          key: PANE,
          worktreeId: null,
          accountId: null,
          stoppedAt: 1_000_000,
          resetsAt: null
        }
        const t = linkSetup({ stops: [[id, stop]], sentInRow: [[id, 3]] })
        t.link.up = true
        expect(t.probes).toEqual([])
        expect(t.scheduled).toEqual([])
        await t.exhaust('chat-1')
        await t.stops.onNetworkProbe()
        expect(t.resumeNativeChat).toHaveBeenCalledTimes(1)
        expect(t.resumeTerminal).not.toHaveBeenCalled()
        expect(t.file.saved?.stops).toEqual([])
      })

      it('that nudge is the last until real progress, then the count starts over', async () => {
        const t = linkSetup()
        t.link.up = true
        await t.exhaust('chat-1')
        await t.stops.onNetworkProbe()
        const { length } = t.probes
        t.cut('chat-1')
        t.advance(60 * 60_000)
        await t.stops.onNetworkTick()
        await t.stops.onNetworkProbe()
        expect(t.resumeNativeChat).toHaveBeenCalledTimes(1)
        expect(t.probes).toHaveLength(length)
        t.stops.onNativeFrame('chat-1', null, workFrame)
        t.cut('chat-1')
        t.advance(60_000)
        await t.stops.onNetworkTick()
        expect(t.resumeNativeChat.mock.calls[1][1]).toContain('попытка 1 из 3')
      })

      it('someone wrote while it waited, even during the probe: no nudge', async () => {
        const t = linkSetup()
        await t.exhaust('chat-1', 'chat-2')
        t.stops.onNativeFrame('chat-1', null, userFrame)
        t.probe.mockImplementationOnce(async () => {
          t.stops.onNativeFrame('chat-2', null, userFrame)
          return true
        })
        await t.stops.onNetworkProbe()
        expect(t.probe).toHaveBeenCalledTimes(1)
        expect(t.resumeNativeChat).not.toHaveBeenCalled()
      })

      it('someone wrote while the handoff was being checked: the nudge is called off', async () => {
        const t = linkSetup()
        await t.exhaust('chat-1')
        t.link.up = true
        t.checkHandoff.mockImplementationOnce(async () => {
          t.stops.onNativeFrame('chat-1', null, userFrame)
          return false
        })
        await t.stops.onNetworkProbe()
        expect(t.checkHandoff).toHaveBeenCalled()
        expect(t.resumeNativeChat).not.toHaveBeenCalled()
      })

      it('the pane no longer holds the cut conversation: nothing is typed into it', async () => {
        const session = (id: string) => ({ providerSession: { key: 'session_id', id } })
        const panes = ['quit:leaf', 'cleared:leaf', 'same:leaf']
        const t = linkSetup()
        panes.forEach((paneKey) =>
          t.stops.onHookStatus({ ...terminalCut, paneKey, ...session('old') })
        )
        const event = { ...limitStop, stopFailureError: undefined }
        t.stops.onHookStatus({
          ...event,
          paneKey: 'quit:leaf',
          hookEventName: 'SessionEnd',
          ...session('old')
        })
        t.stops.onHookStatus({
          ...event,
          paneKey: 'cleared:leaf',
          hookEventName: 'SessionStart',
          ...session('new')
        })
        t.stops.onHookStatus({
          ...event,
          paneKey: 'same:leaf',
          hookEventName: 'Notification',
          ...session('old')
        })
        t.advance(60_000)
        await t.stops.onNetworkTick()
        expect(t.resumeTerminal.mock.calls.map((call) => call[0])).toEqual(['same:leaf'])
      })

      it('a tool result or a subagent prompt is not someone writing', async () => {
        const t = linkSetup()
        t.link.up = true
        await t.exhaust('chat-1')
        t.stops.onNativeFrame('chat-1', null, { ...userFrame, parent_tool_use_id: 'sub' })
        t.stops.onNativeFrame('chat-1', null, {
          ...userFrame,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' }] }
        })
        await t.stops.onNetworkProbe()
        expect(t.resumeNativeChat).toHaveBeenCalledTimes(1)
      })

      it('switched off while waiting, before or during the probe: nothing is probed or sent', async () => {
        const t = linkSetup()
        await t.exhaust('chat-1')
        t.enabled.on = false
        await t.stops.onNetworkProbe()
        expect(t.probe).not.toHaveBeenCalled()
        t.enabled.on = true
        await t.exhaust('chat-2')
        t.probe.mockImplementationOnce(async () => {
          t.enabled.on = false
          return true
        })
        await t.stops.onNetworkProbe()
        expect(t.resumeNativeChat).not.toHaveBeenCalled()
      })

      it('many chats share one probe, at least a minute apart, also when one overlaps', async () => {
        const t = linkSetup()
        await t.exhaust('chat-1', 'chat-2', 'chat-3')
        expect(t.probes).toHaveLength(1)
        await Promise.all([t.stops.onNetworkProbe(), t.stops.onNetworkProbe()])
        expect(t.probe).toHaveBeenCalledTimes(1)
        expect(t.probes).toHaveLength(2)
        expect(Math.min(...t.probes)).toBeGreaterThanOrEqual(60_000)
        // A night asleep: the timer fires late, and the wait is still there.
        t.advance(9 * 60 * 60_000)
        t.link.up = true
        await t.stops.onNetworkProbe()
        expect(t.resumeNativeChat).toHaveBeenCalledTimes(3)
        expect(t.probes).toHaveLength(2)
      })

      it('a restart of the app keeps the wait and the spent count', async () => {
        const before = linkSetup()
        await before.exhaust('chat-1', 'chat-2')
        before.stops.onNativeFrame('chat-2', null, userFrame)
        const after = linkSetup(before.file.saved)
        after.advance(30 * 60_000)
        after.link.up = true
        expect(after.probes).toHaveLength(1)
        await after.stops.onNetworkProbe()
        expect(after.resumeNativeChat.mock.calls.map((call) => call[0])).toEqual(['chat-1'])
        const again = linkSetup(after.file.saved)
        again.cut('chat-1')
        expect(again.probes).toEqual([])
        expect(again.scheduled).toEqual([])
      })

      it('a restart during a nudge does not send it twice', async () => {
        const t = linkSetup()
        t.link.up = true
        await t.exhaust('chat-1')
        let atSend: ClaudeNetworkStopsSaved | null = null
        t.resumeNativeChat.mockImplementationOnce(async () => {
          atSend = structuredClone(t.file.saved)
          return true
        })
        await t.stops.onNetworkProbe()
        const after = linkSetup(atSend)
        expect(after.probes).toEqual([])
        expect(after.scheduled).toEqual([])
      })
    })
  })
})
