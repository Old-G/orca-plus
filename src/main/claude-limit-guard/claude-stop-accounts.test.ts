import { describe, expect, it, vi } from 'vitest'
import { createClaudeLimitStops } from './claude-limit-stops'

const PANE = 'tab-1:leaf-1'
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
    const resumeTerminal = vi.fn(async () => true)
    const moveTerminal = vi.fn(async (_paneKey: string) => move())
    const stops = createClaudeLimitStops({
      now: () => 1_000_000,
      activeAccountId: () => active.id,
      resumeTerminal,
      resumeNativeChat: vi.fn(async () => true),
      onChanged: vi.fn(),
      terminalAccountId: () => pane.account,
      terminalHoldsDraft: async () => pane.draft,
      terminalIsOpen: () => pane.open,
      moveTerminal,
      scheduleLateFollow: (step) => lateFollows.push(step)
    })
    const switchTo = (id: string): Promise<void> => {
      active.id = id
      return stops.onAccountChanged(id)
    }
    return { stops, pane, active, resumeTerminal, moveTerminal, switchTo, lateFollows }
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

  it('a sign-in stop on account A continues when A is selected again', async () => {
    const { stops, pane, resumeTerminal, switchTo } = paneSetup(async () => 'stays')
    stops.onHookStatus(authStop)
    await switchTo('new')
    expect(resumeTerminal).not.toHaveBeenCalled()
    pane.account = 'old'
    await switchTo('old')
    expect(resumeTerminal.mock.calls).toEqual([[PANE]])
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
    expect(await stops.resumeAuthStops()).toBe(1)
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

  it('a restarted pane whose prompt was refused waits while its input cannot be read', async () => {
    const { stops, pane, resumeTerminal, switchTo } = paneSetup(async () => 'restarted')
    pane.draft = null
    stops.onHookStatus(authStop)
    await switchTo('new')
    expect(resumeTerminal).not.toHaveBeenCalled()
    pane.account = 'new'
    await stops.resumeAuthStops()
    expect(resumeTerminal).toHaveBeenCalledTimes(1)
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
