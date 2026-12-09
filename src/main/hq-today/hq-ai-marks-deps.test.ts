import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import { installHqAiMarks, type HqAiMarks } from './hq-ai-marks'
import { hqMarkAnswerDelivered } from './hq-ai-marks-deps'

afterEach(() => installHqAiMarks(null))

function delivered(over: Partial<PulseWaiting>): PulseWaiting {
  return {
    sourceRef: 'slack:DAAAA0001:1700000000.000100',
    agentSessionId: 'asker',
    reply: 'yes',
    replyTs: '1700000100.000100',
    replyDeliveredAt: 3,
    ...over
  } as PulseWaiting
}

describe('hqMarkAnswerDelivered: every answer pass puts the 🤖 on what it delivered', () => {
  function wire(result: PulseWaiting | null) {
    const take = vi.fn()
    installHqAiMarks({ take } as unknown as HqAiMarks)
    const runtime = { pulseMarkWaitingReplyDelivered: vi.fn(() => result) }
    return { take, runtime }
  }

  it('takes the answer’s messages into the chat it reached', () => {
    const { take, runtime } = wire(delivered({ replyDeliveredTo: 'picked' }))
    expect(
      hqMarkAnswerDelivered(runtime, 'w1', '1700000100.000100', false, 'picked')
    ).toMatchObject({
      replyDeliveredTo: 'picked'
    })
    expect(runtime.pulseMarkWaitingReplyDelivered).toHaveBeenCalledWith(
      'w1',
      '1700000100.000100',
      false,
      'picked'
    )
    expect(take).toHaveBeenCalledWith(
      [{ channel: 'DAAAA0001', ts: '1700000100.000100' }],
      'picked',
      'answer'
    )
  })

  it('a skipped answer or an unknown waiting reached no chat', () => {
    const skipped = wire(delivered({ replySkipped: true }))
    hqMarkAnswerDelivered(skipped.runtime, 'w1', undefined, true)
    expect(skipped.take).not.toHaveBeenCalled()
    const gone = wire(null)
    expect(hqMarkAnswerDelivered(gone.runtime, 'w1')).toBeNull()
    expect(gone.take).not.toHaveBeenCalled()
  })
})
