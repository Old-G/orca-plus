// Custom build (hq-send-to-project): the phone's calls behind a card sent to several projects.
import * as z from 'zod'
import type { HqCardParts } from '../../../src/shared/hq-send-to-project'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { hqpUnansweredSend, type HqpUnansweredSend } from './hq-card-to-project-calls'
import { isHqPlusMacTooOld } from './hq-plus-phone-operations'

type CardRef = { id: string; refId: string }

const Sent = z.object({
  state: z.literal('sent'),
  names: z.array(z.string()).optional(),
  edited: z.literal(true).optional()
})
const named = { slug: z.string(), name: z.string() }
const Parts = z.object({
  state: z.literal('parts'),
  parts: z.array(
    z.discriminatedUnion('state', [
      z.object({ ...named, state: z.literal('sent') }),
      z.object({ ...named, state: z.literal('waiting') }),
      z.object({
        ...named,
        state: z.literal('stopped'),
        error: z.string(),
        leads: z.array(z.object({ sessionId: z.string(), name: z.string() })).optional()
      })
    ])
  )
})
const Refused = z.object({ state: z.literal('refused'), error: z.string() })
const PartsReply = z.discriminatedUnion('state', [Sent, Parts]).nullable()

const cardPartsRead = defineRpcOperation({
  name: 'hq-plus.card-parts',
  method: 'hq.cardParts',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-card-parts', PartsReply)
})
const cardToProjectsSend = defineRpcOperation({
  name: 'hq-plus.card-to-projects',
  method: 'hq.sendCardToProjects',
  // Why this one: it alone tells the Mac's own refusal from a reply that got lost.
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-plus-card-to-projects',
    z.discriminatedUnion('state', [Sent, Parts, Refused])
  )
})
const cardPartLeave = defineRpcOperation({
  name: 'hq-plus.card-part-leave',
  method: 'hq.leaveCardPart',
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-card-part-leave', PartsReply)
})

/** `null`: the card is not out to several projects. */
export type HqpPartsAnswer = HqCardParts | null
export type HqpPartsOutcome =
  | HqpPartsAnswer
  | { state: 'refused'; error: string }
  | HqpUnansweredSend

/** `old`: this Mac's phone calls know nothing of parts. `unknown`: they could not be read. */
export async function readCardParts(
  client: RpcClient,
  { id, refId }: CardRef
): Promise<HqpPartsAnswer | 'old' | 'unknown'> {
  try {
    return await runRpcOperation(client, cardPartsRead, { id, refId })
  } catch (error) {
    return isHqPlusMacTooOld(error) ? 'old' : 'unknown'
  }
}

/** The first press to several projects, or the repeat to one of a card already out to them. */
export async function sendCardToProjects(
  client: RpcClient,
  slugs: readonly string[],
  { id, refId }: CardRef,
  lead?: string
): Promise<HqpPartsOutcome> {
  try {
    return await runRpcOperation(
      client,
      cardToProjectsSend,
      { slugs: [...slugs], id, refId, ...(lead ? { lead } : {}) },
      { failWhenDisconnected: true }
    )
  } catch (error) {
    return hqpUnansweredSend(error)
  }
}

export async function leaveCardPart(
  client: RpcClient,
  slug: string,
  { id, refId }: CardRef
): Promise<HqpPartsOutcome> {
  try {
    return await runRpcOperation(
      client,
      cardPartLeave,
      { slug, id, refId },
      { failWhenDisconnected: true }
    )
  } catch (error) {
    return hqpUnansweredSend(error)
  }
}
