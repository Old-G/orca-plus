import { describe, expect, it, vi } from 'vitest'
import { hqRouterSlackOwnerLine, logHqRouterSlackOwner } from './hq-router-log'

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0)

describe('R5d: the owner Slack calls in hq-router.log', () => {
  it('writes a done ✅ with its message', () => {
    expect(hqRouterSlackOwnerLine('ack', 'done', { channel: 'C1', ts: '2.0' }, NOW)).toBe(
      '2026-11-29T12:00:00.000Z ✅ C1 2.0 done\n'
    )
  })

  it('names missing-scope and what to do about it', () => {
    const line = hqRouterSlackOwnerLine(
      'post',
      'missing-scope',
      { channel: 'C1', ts: '1.0', id: 'd7' },
      NOW
    )
    expect(line).toContain('post C1 1.0 draft d7 missing-scope')
    expect(line).toContain('reactions:write')
  })

  it('writes failures and a missing token as their own words', () => {
    const write = vi.fn()
    logHqRouterSlackOwner('ack', 'failed', { channel: 'C1', ts: '2.0' }, write, NOW)
    logHqRouterSlackOwner('ack', 'no-token', { channel: 'C1', ts: '2.0' }, write, NOW)
    expect(write.mock.calls.map(([line]) => line.trim().split(' ').slice(1, 5).join(' '))).toEqual([
      '✅ C1 2.0 failed:',
      '✅ C1 2.0 no-token:'
    ])
  })
})
