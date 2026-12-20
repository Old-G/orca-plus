import { afterEach, expect, it } from 'vitest'
import { CHAT_SEND_EXACT_CAPABILITY } from '../../../../shared/rpc-contract/hq-journal-params'
import { provideHqThreads, type HqThreads } from '../../../hq-journal/hq-journal-threads'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { HQ_JOURNAL_METHODS } from './hq-journal'

afterEach(() => provideHqThreads(null))

// Why: an external client sends exact only where status.get names it; a dropped exact reaches a successor chat.
it('names chat.send.exact only on a host whose chat.send hands exact and revive to the send', async () => {
  const runtime = new OrcaRuntimeService(null)
  expect(runtime.getStatus().capabilities).not.toContain(CHAT_SEND_EXACT_CAPABILITY)

  const sent: unknown[] = []
  const threads: Partial<HqThreads> = {
    send: async (_caller, message) => {
      sent.push(message)
      return { sessionId: 'session-1', reopened: false } as Awaited<ReturnType<HqThreads['send']>>
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat.send calls only send().
  provideHqThreads(threads as HqThreads)
  expect(runtime.getStatus().capabilities).toContain(CHAT_SEND_EXACT_CAPABILITY)

  const chatSend = HQ_JOURNAL_METHODS.find((method) => method.name === 'chat.send')!
  const params = chatSend.params.parse({
    address: 'session-1',
    text: 'Approved',
    exact: true,
    onClosed: 'revive'
  })
  const context: RpcContext = {
    runtime,
    caller: { kind: 'desktop' },
    callerScope: { kind: 'owner' }
  }
  await chatSend.handler(params as never, context)
  expect(sent).toEqual([expect.objectContaining({ exact: true, onClosed: 'revive' })])

  provideHqThreads(null)
  expect(runtime.getStatus().capabilities).not.toContain(CHAT_SEND_EXACT_CAPABILITY)
})
