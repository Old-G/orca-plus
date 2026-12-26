// Custom build (P7a): what Progress is drawn from on the phone — the plans' stages, the chats' handoffs and
// the projects, asked again while the lines are on screen. A failed reread keeps the lines already shown.
import * as z from 'zod'
import type { HqChatLinksResult } from '../../../src/shared/hq-chat-links'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { isHqChatContinuations } from '../../../src/shared/hq-chat-links'
import type {
  HqProgressChat,
  HqProgressFacts,
  HqProgressWork
} from '../../../src/shared/hq-progress'
import type { HqProgressKnownProject } from '../../../src/shared/hq-progress-project'
import { hqProgressFollow } from '../../../src/shared/hq-progress-screen'
import { isHqProgressFacts } from '../../../src/shared/hq-plus-rpc-readers'
import { errorText } from '../hq/use-mobile-hq-poll'
import { defineRpcOperation, runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { hqPlusPhoneChatSession } from './hq-plus-phone-feed'
import { isHqPlusMacTooOld } from './hq-plus-phone-operations'

const progressFactsRead = defineRpcOperation({
  name: 'hq-progress.facts',
  method: 'hq.workStages',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-progress-facts', z.unknown())
})
const progressProjectsRead = defineRpcOperation({
  name: 'hq-progress.projects',
  method: 'repo.list',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-progress-projects',
    z.object({
      repos: z.array(z.object({ id: z.string(), displayName: z.string(), path: z.string() }))
    })
  )
})
export const hqProgressChatPlace = defineRpcOperation({
  name: 'hq-progress.chat-place',
  method: 'hq.liveChat',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant('hq-progress-chat-place', z.object({ worktreeId: z.string().nullable() }))
})
export const hqProgressChatNext = defineRpcOperation({
  name: 'hq-progress.chat-next',
  method: 'hq.liveChat',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-progress-chat-next',
    z.object({ next: z.object({ sessionId: z.string(), name: z.string().nullable() }).nullish() })
  )
})
export const hqProgressPageRead = defineRpcOperation({
  name: 'hq-progress.page',
  method: 'hqProjects.runsPage',
  acceptance: 'require-result-or-throw',
  barrier: 'on-settle',
  read: rpcResultVariant(
    'hq-progress-page',
    z.union([
      z.object({ ok: z.literal(true), markdown: z.string() }),
      z.object({ ok: z.literal(false), error: z.string() })
    ])
  )
})

/** In place of the reason: the Mac predates Progress on the phone. */
export const HQ_PROGRESS_OLD_HOST = 'old-host'

type Steps = HqChatLinksResult['continues']
export type MobileHqProgressRead = {
  facts: HqProgressFacts
  continues: Steps
  projects: readonly HqProgressKnownProject[]
}

const sinceSchema = z.looseObject({
  plans: z.array(z.object({ stamp: z.string(), work: z.unknown().optional() })),
  continues: z.unknown()
})
/** By stamp, the plans of the last answer: kept with the link, so coming back to the screen is cheap too. */
const heldPlans = new WeakMap<RpcClient, ReadonlyMap<string, HqProgressWork>>()

async function readFacts(
  client: RpcClient,
  chats: string[]
): Promise<Omit<MobileHqProgressRead, 'projects'> | null> {
  const held = heldPlans.get(client) ?? new Map<string, HqProgressWork>()
  const since = sinceSchema.safeParse(
    await runRpcOperation(client, progressFactsRead, { since: { known: [...held.keys()], chats } })
  )
  if (!since.success) {
    return null
  }
  const { plans, continues, ...rest } = since.data
  const facts: unknown = { ...rest, works: plans.map(({ stamp, work }) => work ?? held.get(stamp)) }
  if (!isHqProgressFacts(facts) || !isHqChatContinuations(continues)) {
    return null
  }
  heldPlans.set(client, new Map(plans.map(({ stamp }, at) => [stamp, facts.works[at]])))
  return { facts, continues }
}

export async function readMobileHqProgress(
  client: RpcClient,
  /** The chats open on the Mac, by session id. */
  chats: string[]
): Promise<{ value: MobileHqProgressRead } | { error: string }> {
  try {
    const [read, { repos }] = await Promise.all([
      readFacts(client, chats),
      runRpcOperation(client, progressProjectsRead)
    ])
    return read ? { value: { ...read, projects: repos } } : { error: HQ_PROGRESS_OLD_HOST }
  } catch (error) {
    return { error: isHqPlusMacTooOld(error) ? HQ_PROGRESS_OLD_HOST : errorText(error) }
  }
}

/** The Mac's open chats as Progress needs them. */
export function mobileHqProgressChats(
  items: readonly HqChatWireItem[],
  continues: Steps
): HqProgressChat[] {
  const before = new Map(continues.map((step) => [step.sessionId, step.fromSessionId]))
  const chats = new Map<string, HqProgressChat>()
  for (const item of items) {
    const sessionId = hqPlusPhoneChatSession(item)
    if (sessionId) {
      chats.set(sessionId, {
        sessionId,
        project: item.slug ?? item.projectName,
        title: item.title || null,
        continues: hqProgressFollow(sessionId, before)
      })
    }
  }
  return [...chats.values()]
}
