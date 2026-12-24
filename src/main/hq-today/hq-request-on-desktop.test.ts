import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runHqBellActionOnDesktop,
  runHqReportDecisionsOnDesktop,
  runHqRequestOnDesktop,
  setHqDesktopSender,
  settleHqReportDecisions
} from './hq-request-on-desktop'

afterEach(() => setHqDesktopSender(null))

describe('a phone request run on the Mac', () => {
  it('hands Do to the window, and says so when no window can take it', () => {
    expect(runHqRequestOnDesktop('C1:1', 'do')).toEqual({
      ok: false,
      error: 'Orca+ has no open window on the Mac to run this in.'
    })
    const send = vi.fn(() => true)
    setHqDesktopSender(send)
    expect(runHqRequestOnDesktop('C1:1', 'do')).toEqual({ ok: true })
    expect(send).toHaveBeenCalledWith('hqProjects:runRequest', { id: 'C1:1', action: 'do' })
    expect(runHqBellActionOnDesktop('i1', 'open')).toEqual({ ok: true })
    expect(send).toHaveBeenLastCalledWith('hqProjects:runBellAction', {
      itemId: 'i1',
      actionId: 'open'
    })
    setHqDesktopSender(() => false)
    expect(runHqRequestOnDesktop('C1:1', 'answer').ok).toBe(false)
  })

  it("tells a report's decisions sent only when the window says so", async () => {
    vi.useFakeTimers()
    try {
      const ids: string[] = []
      setHqDesktopSender((_channel, payload) => {
        ids.push(String(Reflect.get(Object(payload), 'id')))
        return true
      })
      const refused = runHqReportDecisionsOnDesktop('updates/x.md', '1 yes')
      const taken = runHqReportDecisionsOnDesktop('updates/y.md', '2 yes')
      settleHqReportDecisions(ids[1], null)
      settleHqReportDecisions(ids[0], 'no room')
      expect(await taken).toEqual({ ok: true })
      expect(await refused).toEqual({ ok: false, error: 'no room' })
      const silent = runHqReportDecisionsOnDesktop('updates/z.md', '3 yes')
      await vi.advanceTimersByTimeAsync(150_000)
      expect(await silent).toEqual({
        ok: false,
        error: expect.stringMatching(/^Unconfirmed/)
      })
      setHqDesktopSender(null)
      expect((await runHqReportDecisionsOnDesktop('updates/x.md', '1 yes')).ok).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
