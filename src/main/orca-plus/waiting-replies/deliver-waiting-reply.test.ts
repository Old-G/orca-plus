import { beforeEach, describe, expect, it, vi } from 'vitest'

const send = vi.fn()
const settle = vi.fn()
vi.mock('../../runtime/orchestration/turn-delivery/send-agent-turn', () => ({
  sendAgentTurn: (...args: unknown[]) => send(...args)
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: {
      store: {
        getRecord: () => ({ lease: { runtimeFence: 1 } }),
        readCommandReceipt: async () => ({ verdict: 'absent' })
      }
    },
    waitForSendSettlement: (...args: unknown[]) => settle(...args)
  })
}))
vi.mock('./native-chat-tab-reveal', () => ({ showNativeChatTab: async () => undefined }))

const { deliverAcceptedToNativeChat, NativeTurnQueuedError, NativeTurnRejectedError } =
  await import('./deliver-waiting-reply')

const queued = (state: string) => ({
  kind: 'queued',
  clientMessageId: 'op',
  commandFingerprint: 'f',
  queued: { messageId: 'q1', position: 1, state }
})
const submitted = (dispatchState: string) => ({
  value: { clientMessageId: 'q2', submission: { clientMessageId: 'q2', dispatchState } }
})
const deliver = () => deliverAcceptedToNativeChat('s1', 'Approved', 'hq-chat-send', 'op')

describe('deliverAcceptedToNativeChat', () => {
  beforeEach(() => {
    send.mockReset()
    settle.mockReset()
  })

  // Codex 20.12 P1: a permission card closed on queue admission, before the chat took the turn.
  it('takes a queued turn only once its dispatched submission is accepted', async () => {
    send.mockResolvedValue(queued('waiting'))
    settle.mockResolvedValue(undefined)
    await expect(deliver()).rejects.toBeInstanceOf(NativeTurnQueuedError)
    send.mockResolvedValue(queued('returned'))
    await expect(deliver()).rejects.toBeInstanceOf(NativeTurnQueuedError)
    send.mockResolvedValue(queued('withdrawn'))
    await expect(deliver()).rejects.toBeInstanceOf(NativeTurnRejectedError)
    send.mockResolvedValue(queued('dispatched'))
    settle.mockResolvedValue(submitted('rejected'))
    await expect(deliver()).rejects.toBeInstanceOf(NativeTurnRejectedError)
    settle.mockResolvedValue(submitted('accepted'))
    await expect(deliver()).resolves.toBe(true)
  })
})
