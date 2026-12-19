import { describe, expect, it } from 'vitest'
import { nativeTurnDispatch } from './deliver-waiting-reply'

const queued = (state: 'waiting' | 'dispatched' | 'returned' | 'withdrawn') =>
  ({
    kind: 'queued',
    clientMessageId: 'm1',
    commandFingerprint: 'f',
    queued: { messageId: 'q1', position: 1, state }
  }) as const

describe('nativeTurnDispatch', () => {
  // Codex 20.12 P1: a permission card closed on queue admission, before the chat took the turn.
  it('counts a queued turn as taken only once its dispatched submission is accepted', () => {
    expect(nativeTurnDispatch(queued('waiting'))).toBe('queued')
    expect(nativeTurnDispatch(queued('dispatched'))).toBe('queued')
    expect(nativeTurnDispatch(queued('returned'))).toBe('rejected')
    expect(nativeTurnDispatch(queued('withdrawn'))).toBe('rejected')
    const submission = (dispatchState: string) =>
      ({ clientMessageId: 'q2', submission: { clientMessageId: 'q2', dispatchState } }) as never
    expect(nativeTurnDispatch(queued('dispatched'), submission('accepted'))).toBe('accepted')
    expect(nativeTurnDispatch(queued('dispatched'), submission('rejected'))).toBe('rejected')
    expect(nativeTurnDispatch(queued('dispatched'), submission('pending'))).toBe('pending')
  })
})
