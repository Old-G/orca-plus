import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  claimHqPress,
  dropClaimedHqPresses,
  runHqBellActionOnDesktop,
  runHqReportDecisionsOnDesktop,
  runHqRequestOnDesktop,
  setHqDesktopSender,
  settleHqPress
} from './hq-request-on-desktop'

const PAIRED = () => true

afterEach(() => setHqDesktopSender(null))

describe('a phone request run on the Mac', () => {
  it('hands Do to the window, and says so when no window can take it', () => {
    expect(runHqRequestOnDesktop('C1:1', 'do', PAIRED)).toEqual({
      ok: false,
      error: 'Orca+ has no open window on the Mac to run this in.'
    })
    const send = vi.fn(() => true)
    setHqDesktopSender(send)
    expect(runHqRequestOnDesktop('C1:1', 'do', PAIRED)).toEqual({ ok: true })
    expect(send).toHaveBeenCalledWith('hqProjects:runRequest', {
      pressId: expect.any(String),
      request: { id: 'C1:1', action: 'do' }
    })
    setHqDesktopSender(() => false)
    expect(runHqRequestOnDesktop('C1:1', 'answer', PAIRED).ok).toBe(false)
  })
})

describe('a phone press the window takes before it runs it', () => {
  let ids: string[] = []
  const bell = () => runHqBellActionOnDesktop('i1', 'done', PAIRED)
  const report = () => runHqReportDecisionsOnDesktop('updates/x.md', '1 yes', PAIRED, 'inbox:r1')

  beforeEach(() => {
    vi.useFakeTimers()
    ids = []
    setHqDesktopSender((channel, payload) => {
      expect(channel).toBe('hqProjects:press')
      ids.push(String(Reflect.get(Object(payload), 'id')))
      return true
    })
  })
  afterEach(() => {
    ids.forEach(claimHqPress)
    dropClaimedHqPresses()
    vi.useRealTimers()
  })

  it('a press the window never took does nothing later', async () => {
    const pressed = bell()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await pressed).toEqual({ ok: false, error: expect.stringMatching(/Nothing was done/) })
    // The window wakes up: too late, the phone was told nothing happened.
    expect(claimHqPress(ids[0])).toBe(false)
    const again = bell()
    expect(claimHqPress(ids[1])).toBe(true)
    expect(claimHqPress(ids[1])).toBe(false)
    settleHqPress(ids[1], null)
    expect(await again).toEqual({ ok: true })
  })

  it('says done, or why not, only on the word of the window', async () => {
    const taken = bell()
    const refused = report()
    ids.forEach(claimHqPress)
    settleHqPress(ids[1], 'no room')
    settleHqPress(ids[0], null)
    expect(await taken).toEqual({ ok: true })
    expect(await refused).toEqual({ ok: false, error: 'no room' })
  })

  it('a silent press answers within the old page wait and holds the card until the window is done', async () => {
    const silent = bell()
    claimHqPress(ids[0])
    expect(await bell()).toEqual({ ok: false, error: expect.stringMatching(/already/i) })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await silent).toEqual({ ok: false, error: expect.stringMatching(/^Unconfirmed/) })
    expect(await bell()).toEqual({ ok: false, error: expect.stringMatching(/already/i) })
    expect(ids).toHaveLength(1)
    settleHqPress(ids[0], null)
    void bell()
    expect(ids).toHaveLength(2)
  })

  it('«To chat» goes past a decision still at work', () => {
    void bell()
    void runHqBellActionOnDesktop('i1', 'to-chat', PAIRED)
    expect(ids).toHaveLength(2)
  })

  it('a window that reloads mid-press lets the card go, unconfirmed', async () => {
    const lost = report()
    const waiting = bell()
    claimHqPress(ids[0])
    dropClaimedHqPresses()
    expect(await lost).toEqual({ ok: false, error: expect.stringMatching(/^Unconfirmed/) })
    expect(claimHqPress(ids[1])).toBe(true)
    settleHqPress(ids[1], null)
    expect(await waiting).toEqual({ ok: true })
    void report()
    expect(ids).toHaveLength(3)
  })

  it('no window: nothing was done, and the card is free', async () => {
    setHqDesktopSender(null)
    const none = { ok: false, error: 'Orca+ has no open window on the Mac to run this in.' }
    expect(await bell()).toEqual(none)
    expect(await bell()).toEqual(none)
  })
})
