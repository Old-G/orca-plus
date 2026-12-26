// Custom build (hq-send-to-project): the phone's calls behind a card's «→ project» button.
import * as z from 'zod'
import type {
  HqProjectLeadState,
  HqSendToProjectResult
} from '../../../src/shared/hq-send-to-project'
import { isHostNotConnectedError } from '../query/host-query-errors'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { hqPlusPagesRead, isHqPlusMacTooOld } from './hq-plus-phone-operations'

type CardRef = { id: string; refId: string }

const Leads = z.array(z.object({ sessionId: z.string(), name: z.string() })).optional()
const Notice = { notice: z.string().optional() }
const Taken = { project: z.string(), sessionId: z.string(), started: z.boolean(), ...Notice }

const SentReply = z.discriminatedUnion('state', [
  z.object({ state: z.literal('sent'), ...Taken }),
  z.object({ state: z.literal('partial'), note: z.string(), ...Taken }),
  z.object({
    state: z.literal('waiting'),
    project: z.string(),
    waitingFor: z.string().optional(),
    note: z.string(),
    ...Notice
  }),
  z.object({
    state: z.literal('refused'),
    // Why any word: a newer Mac may know reasons this page does not; `error` says them all.
    reason: z.string(),
    error: z.string(),
    chat: z.string().optional(),
    project: z.string().optional(),
    leads: Leads
  })
])
type Refused = Omit<Extract<HqSendToProjectResult, { state: 'refused' }>, 'reason'> & {
  reason: string
}
export type HqpSentReply = Exclude<HqSendToProjectResult, { state: 'refused' }> | Refused

const StatesReply = z.array(
  z.object({
    slug: z.string(),
    state: z.string(),
    sessionId: z.string().optional(),
    reason: z.string().optional(),
    error: z.string().optional(),
    leads: Leads
  })
)
export type HqpLeadState = {
  slug: string
  state: HqProjectLeadState['state'] | (string & {})
  sessionId?: string
  reason?: string
  error?: string
  leads?: { sessionId: string; name: string }[]
}

const cardToProjectSend = defineRpcOperation({
  name: 'hq-plus.card-to-project',
  method: 'hq.sendCardToProject',
  // Why this one: it alone tells the Mac's own refusal from a reply that got lost.
  acceptance: 'require-result-or-throw-message',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-card-to-project', SentReply)
})

const projectLeadStatesRead = defineRpcOperation({
  name: 'hq-plus.project-lead-states',
  method: 'hq.projectLeadStates',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-plus-project-lead-states', StatesReply)
})

/** `unknown`: the Mac may have it, so only a check may follow. `offline`, `failed`: this call did nothing. */
export type HqpUnansweredSend =
  | { state: 'unknown' }
  | { state: 'offline' }
  | { state: 'failed'; message: string }
export type HqpSendOutcome = HqpSentReply | HqpUnansweredSend

export function hqpUnansweredSend(error: unknown): HqpUnansweredSend {
  if (error instanceof RpcRefusedError) {
    return { state: 'failed', message: error.message }
  }
  const neverLeft = !isRpcDeliveryUnknown(error) && isHostNotConnectedError(error)
  return { state: neverLeft ? 'offline' : 'unknown' }
}

export async function sendCardToProject(
  client: RpcClient,
  slug: string,
  { id, refId }: CardRef,
  check = false
): Promise<HqpSendOutcome> {
  try {
    return await runRpcOperation(
      client,
      cardToProjectSend,
      { slug, id, refId, ...(check ? { check: true as const } : {}) },
      // Why: a press made without a link must not reach a chat when the link returns.
      { failWhenDisconnected: true }
    )
  } catch (error) {
    return hqpUnansweredSend(error)
  }
}

/** `old`: this Mac cannot send a card to a project. `unknown`: the hint could not be read. */
export async function readLeadStates(
  client: RpcClient,
  slugs: string[],
  { id, refId }: CardRef
): Promise<HqpLeadState[] | 'old' | 'unknown'> {
  try {
    return await runRpcOperation(client, projectLeadStatesRead, { slugs, id, refId })
  } catch (error) {
    return isHqPlusMacTooOld(error) ? 'old' : 'unknown'
  }
}

/** Every project HQ has a page for; null when the list could not be read. */
export async function readProjectSlugs(client: RpcClient): Promise<string[] | null> {
  try {
    const reply = await runRpcOperation(client, hqPlusPagesRead)
    return reply.ok ? [...new Set(reply.pages.map((page) => page.slug))].sort() : null
  } catch {
    return null
  }
}
