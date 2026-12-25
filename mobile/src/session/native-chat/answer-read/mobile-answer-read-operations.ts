// Custom build (owner-asks, F3): the owner's messages in the chat open on the phone, and word to the Mac that
// he read an answer there.
import * as z from 'zod'
import { defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

const askSchema = z.object({
  askId: z.string(),
  sessionId: z.string(),
  askedAt: z.number(),
  state: z.enum(['waiting', 'answered', 'stopped', 'notSent']),
  answeredAt: z.number().nullable(),
  itemId: z.string().nullable(),
  answerItemId: z.string().nullable(),
  seenAt: z.number().nullable()
})

export const hqOwnerAsksRead = defineRpcOperation({
  name: 'hq.owner-asks',
  method: 'hq.ownerAsks',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-owner-asks', z.object({ asks: z.array(askSchema) }))
})

export const hqAskSeen = defineRpcOperation({
  name: 'hq.ask-seen',
  method: 'hq.askSeen',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-ask-seen', z.object({ ok: z.literal(true) }))
})
