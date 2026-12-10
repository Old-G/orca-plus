import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PulseWaiting } from '../../shared/pulse-types'
import { installHqAiMarks, type HqAiMarks } from './hq-ai-marks'
import { hqMarkAnswerDelivered } from './hq-ai-marks-deps'

afterEach(() => installHqAiMarks(null))

const WAITING: PulseWaiting = {
  id: 'w1',
  direction: 'on-them',
  personId: null,
  project: null,
  title: '',
  detail: null,
  source: 'slack',
  sourceRef: null,
  status: 'open',
  dueAt: null,
  resolution: null,
  createdAt: 0,
  resolvedAt: null,
  agentSessionId: null,
  paneKey: null,
  worktreeId: null,
  reply: null,
  replyAuthor: null,
  replyTs: null,
  repliedAt: null,
  replyDeliveredAt: null
}

function delivered(over: Partial<PulseWaiting>): PulseWaiting {
  return {
    ...WAITING,
    sourceRef: 'slack:DAAAA0001:1700000000.000100',
    agentSessionId: 'asker',
    title: 'Ship it today?',
    reply: 'yes',
    replyTs: '1700000100.000100',
    replyDeliveredAt: 3,
    ...over
  }
}

describe('hqMarkAnswerDelivered: every answer pass puts the 🤖 on what it delivered', () => {
  function wire(result: PulseWaiting | null) {
    const take = vi.fn()
    const marks: HqAiMarks = { take, release: () => {}, already: () => null, finish: async () => 0 }
    installHqAiMarks(marks)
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
      'answer',
      // Owner 10.12: the answer's words ride along for its Router card — no Slack read.
      expect.objectContaining({ channel: 'DAAAA0001', ts: '1700000100.000100', text: 'yes' }),
      // Owner 10.12: what the chat asked, for the work check («привет» gets no 🤖).
      'Ship it today?'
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
