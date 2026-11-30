import { describe, expect, it, vi } from 'vitest'
import { readHqPlusFeed } from './hq-plus-feed-read'

const part = (ids: string[], rows: Record<string, unknown> = {}) => ({ ids, rows })
const whole = (version: string) => ({
  delta: {
    version,
    basis: null,
    same: false,
    now: 1,
    parts: {
      entries: part(['e1'], { e1: { id: 'e1' } }),
      sessions: part([]),
      inbox: part([]),
      conversations: part([])
    },
    waitingPlaces: {}
  }
})

describe('readHqPlusFeed (P1c)', () => {
  it('names no version first, then the copy it holds', async () => {
    const call = vi.fn(async (): Promise<unknown> => whole('v1'))
    const first = await readHqPlusFeed(call, { since: 0 }, null)
    expect(call).toHaveBeenLastCalledWith('hq.feed', { since: 0, delta: '' })
    expect(first.kind === 'delta' && first.copy.result.entries).toEqual([{ id: 'e1' }])
    if (first.kind !== 'delta') {
      throw new Error('expected a delta')
    }
    call.mockResolvedValueOnce({
      delta: { version: 'v1', basis: 'v1', same: true, now: 2, parts: null, waitingPlaces: null }
    })
    const second = await readHqPlusFeed(call, { since: 0 }, first.copy)
    expect(call).toHaveBeenLastCalledWith('hq.feed', { since: 0, delta: 'v1' })
    expect(second.kind === 'delta' && second.copy).toBe(first.copy)
  })

  it('asks again whole when the delta does not fit its copy', async () => {
    const call = vi.fn(async (): Promise<unknown> => whole('v1'))
    const first = await readHqPlusFeed(call, {}, null)
    if (first.kind !== 'delta') {
      throw new Error('expected a delta')
    }
    call.mockResolvedValueOnce({
      delta: { ...whole('v9').delta, basis: 'other', parts: { ...whole('v9').delta.parts } }
    })
    call.mockResolvedValueOnce(whole('v10'))
    const next = await readHqPlusFeed(call, {}, first.copy)
    expect(call).toHaveBeenLastCalledWith('hq.feed', { delta: '' })
    expect(next.kind === 'delta' && next.copy.version).toBe('v10')
  })

  it('an older host answers the whole feed, read as before', async () => {
    const value = { entries: [], sessions: [], inbox: [], now: 1 }
    const read = await readHqPlusFeed(
      vi.fn(async () => value),
      {},
      null
    )
    expect(read).toEqual({ kind: 'whole', value })
  })
  it('a host that went back to whole answers mid-session is read whole', async () => {
    const call = vi.fn(async (): Promise<unknown> => whole('v1'))
    const first = await readHqPlusFeed(call, {}, null)
    if (first.kind !== 'delta') {
      throw new Error('expected a delta')
    }
    const value = { entries: [], sessions: [], inbox: [], now: 1 }
    call.mockResolvedValueOnce({ delta: { ...whole('v2').delta, basis: 'gone' } })
    call.mockResolvedValueOnce(value as never)
    expect(await readHqPlusFeed(call, {}, first.copy)).toEqual({ kind: 'whole', value })
  })
})
