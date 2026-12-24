import { expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hqPlusChatSend } from './hq-plus-phone-operations'
import { replyOnHqPlusPhoneCard } from './hq-plus-phone-actions'

const sent = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('../transport/rpc/rpc-operation', async (original) => ({
  ...(await original<object>()),
  runRpcOperation: sent
}))

const card = {
  kind: 'card',
  type: 'move',
  open: true,
  title: 'Which price?',
  address: null,
  sessionId: 'chat-1',
  inbox: null,
  entry: null
} as unknown as HqPlusCard

it('answers a chat with no thread in that very chat, now or never', async () => {
  const client: RpcClient = Object.create(null)
  expect(await replyOnHqPlusPhoneCard(client, card, ' the new one ', null)).toEqual({ ok: true })
  expect(sent).toHaveBeenCalledExactlyOnceWith(
    client,
    hqPlusChatSend,
    {
      address: 'chat-1',
      text: 'Orca+ · the owner answered your last turn from HQ+ («Which price?»):\n"""\nthe new one\n"""',
      exact: true,
      onClosed: 'revive'
    },
    { failWhenDisconnected: true }
  )
})
