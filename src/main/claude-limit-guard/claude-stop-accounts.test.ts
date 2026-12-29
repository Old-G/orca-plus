import { describe, expect, it, vi } from 'vitest'
import type { InactiveAccountUsage } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { claudeAuthStopBellItem } from '../../shared/pulse-bell'
import { claudeStopsOnSignIn, nextClaudeSignInSwitch } from '../../shared/claude-rejected-sign-in'
import { createClaudeLimitStops } from './claude-limit-stops'
import { resumeTerminal as typeContinue } from './claude-terminal-nudge'

const PANE = 'tab-1:leaf-1'
const spare: InactiveAccountUsage = {
  accountId: 'spare',
  updatedAt: 2,
  isFetching: false,
  rateLimits: {
    provider: 'claude',
    session: { usedPercent: 5, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 2,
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

describe('claude terminals on the account a switch left', () => {
  function paneSetup(move: () => Promise<'continued' | 'restarted' | 'stays'>) {
    const active = { id: 'old' }
    const pane: { account: string | undefined; open: boolean; draft: boolean | null } = {
      account: 'old',
      open: true,
      draft: false
    }
    const lateFollows: (() => Promise<void>)[] = []
    const order: string[] = []
    const resumeTerminal = vi.fn(async (_paneKey: string): Promise<boolean | 'held'> => true)
    const moveTerminal = vi.fn(async (_paneKey: string) => move())
    const stops = createClaudeLimitStops({
      now: () => 1_000_000,
      activeAccountId: () => active.id,
      resumeTerminal,
      resumeNativeChat: vi.fn(async () => true),
      onChanged: () => order.push('published'),
      onSignInRejected: (id) => order.push(`rejected ${id}`),
      onSignInAnswered: (id) => order.push(`answered ${id}`),
      terminalAccountId: () => pane.account,
      terminalHoldsDraft: async () => pane.draft,
      terminalIsOpen: () => pane.open,
      moveTerminal,
      scheduleLateFollow: (step) => lateFollows.push(step)
    })
    const switchTo = (id: string, how?: { withoutOwner?: boolean }): Promise<void> => {
      active.id = id
      return stops.onAccountChanged(id, how)
    }
    return { stops, pane, active, resumeTerminal, moveTerminal, switchTo, lateFollows, order }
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
    expect(resumeTerminal.mock.calls.map((call) => call[0])).toEqual(['tab-2:leaf-1'])
    expect(stops.list().map((stop) => stop.key)).toEqual([PANE])
  })

  it('a chat refused on a remote host never changes the account of this machine', () => {
    const { stops, pane } = paneSetup(async () => 'stays')
    const target = () =>
      nextClaudeSignInSwitch({
        activeAccountId: 'old',
        inactive: [spare],
        rejected: [{ accountId: 'old', at: 1 }],
        settings: { automaticAccountSwitching: true },
        facts: new Map([['spare', { runsOnSystemDefault: false, billsApiKey: false }]]),
        stoppedOnSignIn: claudeStopsOnSignIn(stops.list(), 'old'),
        othersReadAt: 3,
        lastAutoSwitchAt: null,
        now: 3
      })
    pane.account = undefined
    stops.onHookStatus({ ...authStop, paneKey: 'remote-tab:leaf-1' })
    expect(stops.list()).toHaveLength(1)
    expect(target()).toBeNull()

    pane.account = 'old'
    stops.onHookStatus(authStop)
    expect(target()).toEqual({ toAccountId: 'spare' })
  })

  const refused = (message: string) => ({
    ...authStop,
    payload: { mainAgent: { failure: { message } } }
  })

  it('a refusal of access is no rejected sign-in: only a switch by the owner continues it', async () => {
    const { stops, resumeTerminal, moveTerminal, switchTo, order, lateFollows } = paneSetup(
      async () => 'continued'
    )
    stops.onHookStatus(refused('Please run /login · API Error: 403 Request not allowed'))
    expect(stops.list()).toEqual([expect.objectContaining({ key: PANE, reason: 'auth' })])
    expect(order).toEqual(['published'])
    expect(claudeStopsOnSignIn(stops.list(), 'old')).toBe(0)

    await switchTo('new', { withoutOwner: true })
    expect(moveTerminal).not.toHaveBeenCalled()
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toHaveLength(1)
    expect(lateFollows).toHaveLength(0)

    await switchTo('third')
    expect(moveTerminal).toHaveBeenCalledTimes(1)
    expect(stops.list()).toEqual([])
  })

  it.each([
    'Please run /login · API Error: 401 Invalid authentication credentials',
    'API Error: 403 OAuth token has been revoked',
    'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"OAuth token has been revoked."}}',
    'Login reached its time limit · Please run /login',
    'OAuth session expired and could not be refreshed'
  ])('a sign-in that ended still counts as rejected: %s', (message) => {
    const { stops, order } = paneSetup(async () => 'stays')
    stops.onHookStatus(refused(message))
    expect(order).toEqual(['rejected old', 'published'])
    expect(claudeStopsOnSignIn(stops.list(), 'old')).toBe(1)
  })

  it('a sign-in stop on account A continues when A is selected again', async () => {
    const { stops, pane, resumeTerminal, switchTo } = paneSetup(async () => 'stays')
    stops.onHookStatus(authStop)
    await switchTo('new')
    expect(resumeTerminal).not.toHaveBeenCalled()
    pane.account = 'old'
    await switchTo('old')
    expect(resumeTerminal.mock.calls.map((call) => call[0])).toEqual([PANE])
    expect(stops.list()).toEqual([])
  })

  it('drops the sign-in stop of a pane that was closed, without a nudge', async () => {
    const { stops, pane, resumeTerminal, moveTerminal, switchTo } = paneSetup(async () => 'stays')
    stops.onHookStatus(authStop)
    pane.account = undefined
    pane.open = false
    await switchTo('new')
    expect(moveTerminal).not.toHaveBeenCalled()
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toEqual([])
  })

  it('Continue moves a pane to the selected account first, and nudges in place when it cannot', async () => {
    let outcome: 'continued' | 'stays' = 'continued'
    const { stops, active, resumeTerminal, moveTerminal } = paneSetup(async () => outcome)
    stops.onHookStatus(authStop)
    active.id = 'new'
    expect(await stops.resumeAuthStops()).toEqual({ resumed: 1, waiting: 0 })
    expect(moveTerminal).toHaveBeenCalledTimes(1)
    expect(resumeTerminal).not.toHaveBeenCalled()

    outcome = 'stays'
    stops.onHookStatus(authStop)
    await stops.resumeAuthStops()
    expect(resumeTerminal).toHaveBeenCalledTimes(1)
    expect(stops.list()).toEqual([])
  })

  it('never types over unsent text: the stop waits, on a switch and on Continue', async () => {
    const { stops, pane, resumeTerminal, switchTo } = paneSetup(async () => 'restarted')
    pane.draft = true
    stops.onHookStatus(authStop)
    await switchTo('new')
    pane.account = 'new'
    await stops.resumeAuthStops()
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toHaveLength(1)

    pane.draft = false
    await stops.resumeAuthStops()
    expect(resumeTerminal).toHaveBeenCalledTimes(1)
    expect(stops.list()).toEqual([])
  })

  it('types nothing while the input cannot be read, on a switch and on Continue', async () => {
    const { stops, pane, resumeTerminal, switchTo } = paneSetup(async () => 'restarted')
    pane.draft = null
    stops.onHookStatus(authStop)
    await switchTo('new')
    pane.account = 'new'
    expect(await stops.resumeAuthStops()).toEqual({ resumed: 0, waiting: 1 })
    expect(resumeTerminal).not.toHaveBeenCalled()
    expect(stops.list()).toEqual([expect.objectContaining({ key: PANE, inputHeld: true })])
  })

  it('Continue counts only the agents that went on, and the held one keeps its card', async () => {
    const { stops, pane, resumeTerminal } = paneSetup(async () => 'stays')
    resumeTerminal.mockImplementation(async (key) => (key === PANE ? 'held' : true))
    stops.onHookStatus(authStop)
    stops.onHookStatus({ ...authStop, paneKey: 'tab-2:leaf-1' })
    expect(claudeAuthStopBellItem(stops.list()).body).not.toContain('unsent text')
    expect(await stops.resumeAuthStops()).toEqual({ resumed: 1, waiting: 1 })
    expect(stops.list().map((stop) => stop.key)).toEqual([PANE])
    expect(claudeAuthStopBellItem(stops.list()).body).toContain('unsent text')

    resumeTerminal.mockImplementation(async () => true)
    pane.draft = false
    expect(await stops.resumeAuthStops()).toEqual({ resumed: 1, waiting: 0 })
    expect(stops.list()).toEqual([])
  })

  it('text typed while the Esc settles is never sent with the prompt', async () => {
    vi.useFakeTimers()
    try {
      let draft = false
      const sendTerminal = vi.fn(async (_handle: string, _input: { text: string }) => {})
      const runtime = {
        parts: {
          records: { getTerminalHandleForPaneKey: () => 'handle' },
          input: { sendTerminal }
        }
      }
      const nudge = typeContinue(runtime as never, PANE, undefined, async () => !draft)
      await vi.advanceTimersByTimeAsync(100)
      draft = true
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await nudge).toBe('held')
      expect(sendTerminal.mock.calls.map((call) => call[1].text)).toEqual(['\x1b'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a pane refused on the old account after the switch follows it at once, only once', async () => {
    const { stops, pane, moveTerminal, switchTo, lateFollows } = paneSetup(async () => 'stays')
    await switchTo('new')
    stops.onHookStatus(authStop)
    expect(stops.list()).toEqual([expect.objectContaining({ accountId: 'old' })])
    await lateFollows.shift()?.()
    expect(moveTerminal).toHaveBeenCalledTimes(1)
    stops.onHookStatus(authStop)
    expect(lateFollows).toEqual([])

    await switchTo('third')
    expect(moveTerminal).toHaveBeenCalledTimes(2)
    pane.account = 'third'
    stops.onHookStatus(authStop)
    expect(lateFollows).toEqual([])
    expect(stops.list()).toHaveLength(1)
  })

  it('reports a rejection before the stop, only for a known account, and an answer after it', () => {
    const { stops, pane, order } = paneSetup(async () => 'stays')
    stops.onHookStatus(authStop)
    stops.onHookStatus(limitStop)
    stops.onHookStatus({ paneKey: PANE, source: 'claude', hookEventName: 'PostToolUse' })
    stops.onHookStatus({ paneKey: PANE, source: 'claude', hookEventName: 'Stop' })
    expect(order).toEqual(['rejected old', 'published', 'published', 'answered old'])
    pane.account = undefined
    stops.onHookStatus(authStop)
    expect(order.slice(4)).toEqual(['published'])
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
