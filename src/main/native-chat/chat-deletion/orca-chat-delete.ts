// The user's Delete chat: stop the chat, then one locked store commit forgets every session of its
// /clear lineage and writes its tombstone. From then on nothing opens, sends to, lists or adopts it;
// its journal rows page out in the background. Workers it started, memory, items, connector threads
// and the agent's own transcript stay.
import { dropMcpAppModelContext } from '../mcp-apps/mcp-app-model-context'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import type { OrcaChatDeleteResult } from '../../../shared/agent-session/chat-deletion/orca-chat-delete'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { dropUnreadBotRequests } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { handOverBotChatToHome } from '../../bots/runs/bot-side-chat-handover'
import type { Bot } from '../../../shared/bot-types'
import { withoutBotHome } from '../../../shared/bots/chats/bot-home-of'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { DeletedChatConversation } from './deleted-chats'
import type { AgentSessionForgetProof } from '../../runtime/agent-session/records/agent-session-forget-proof'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { historyRowOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import {
  chatConversations,
  historyOwnershipKeys,
  ownershipKey
} from '../agent-session-wire/host/structured-provider-session-ownership'
import { forgetHostChatFiles } from '../chat-files/chat-file-cleanup'
import { withdrawClientAsksOf } from '../../runtime/orchestration/federation/client-asks/client-ask-queue'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import { retireChatRuns } from '../../runtime/orchestration/db/runs/retired-coordinator-runs'
import {
  dropListedProviderRelay,
  keptProviderRelay
} from '../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import {
  codexRootThreadIds,
  stopKeptAgent
} from '../agent-session-wire/termination/structured-agent-session-kept-agent-stop'
import { holdClosedStructuredAgentSessionSends } from '../agent-session-wire/delivery/structured-agent-session-queued-pause'
import { withdrawUnsettledQueuedMessages } from '../agent-session-wire/delivery/structured-agent-session-queued-stop'
import { queuedByPersonInOrca } from '../agent-session-journal/queued-messages/queued-message-table'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

type ChatHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

// A send that reopens the chat between its stop and the commit is stopped again, this many times.
const STOP_ATTEMPTS = 3

/** The chat a session belongs to: every record its /clear lineage shares, keyed by its first. */
function chatLineage(
  host: ChatHost,
  sessionId: string
): { root: string; records: AgentSessionRecord[] } | null {
  const { store } = host.deps
  if (!store.getRecord(sessionId) && store.chatMove(sessionId)?.state !== 'moved') {
    return null
  }
  const resolve = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
  const rootOf = (id: string) => (isOrcaSessionId(id) ? resolve(id) : id)
  const root = rootOf(sessionId)
  return {
    root,
    records: store.listRecords('deletion').filter((record) => rootOf(record.sessionId) === root)
  }
}

/** Every conversation the leaving chats hold, active or past, except any another saved chat still holds. */
function conversationsHeldOnlyBy(
  store: ChatHost['deps']['store'],
  leavingIds: readonly string[]
): DeletedChatConversation[] {
  const leaving = new Map(
    leavingIds.flatMap((id) => {
      const chat = store.getConversation(id)
      return chat ? chatConversations(chat).map((held) => [ownershipKey(held), held] as const) : []
    })
  )
  const heldElsewhere = ({ provider, providerSessionId }: DeletedChatConversation) => {
    // Providers listed under one row agent name the same conversation.
    const rowAgents = structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []
    return [provider, ...rowAgents.flatMap(historyRowOwners)].some((owner) =>
      store
        .conversationIdsKeyedBy(
          historyOwnershipKeys,
          ownershipKey({ provider: owner, providerSessionId })
        )
        .some((id) => !leavingIds.includes(id))
    )
  }
  return [...leaving.values()].filter((held) => !heldElsewhere(held))
}

/** A worker chat an orchestration still waits on settles through its record. */
const ownsOpenDispatch = (host: ChatHost, records: readonly AgentSessionRecord[]): boolean =>
  records.some((record) => host.deps.hasOpenDispatch?.(record) === true)

/** Holds every session's conversation lane, in a fixed order so two deletes never deadlock. */
function inLanes<T>(
  host: ChatHost,
  sessionIds: readonly string[],
  work: () => Promise<T>
): Promise<T> {
  const [first, ...rest] = [...sessionIds].sort()
  return first === undefined ? work() : host.serialize(first, () => inLanes(host, rest, work))
}

type ForgetProofOf = (sessionIds: readonly string[]) => AgentSessionForgetProof

type Commit = 'forgotten' | 'reopened' | 'changed' | 'refused' | 'worker'

/** An unattended delete that found its chat opened or changed: nothing was stopped or deleted. */
export type OrcaChatUnattendedDeleteResult = OrcaChatDeleteResult | { outcome: 'changed' }

/** Inside every lane nothing can load the chat or start a turn: forget the lineage in one commit. */
function commitChatDeletion(
  host: ChatHost,
  chatId: string,
  records: readonly AgentSessionRecord[],
  ifStill?: () => boolean,
  proofOf?: ForgetProofOf
): Promise<Commit> {
  const sessionIds = records.map((record) => record.sessionId)
  return inLanes(host, sessionIds, async (): Promise<Commit> => {
    if (sessionIds.some(host.hasSession)) {
      return 'reopened'
    }
    // Read again in the lanes: a send since the first read may have added a provider conversation.
    const current = sessionIds.flatMap((id) => host.deps.store.getRecord(id) ?? [])
    if (ownsOpenDispatch(host, current)) {
      return 'worker'
    }
    if (ifStill && !ifStill()) {
      return 'changed'
    }
    let changed = false
    const forgotten = await host.deps.store
      .forgetChat({
        chatId,
        sessionIds,
        conversations: () => conversationsHeldOnlyBy(host.deps.store, sessionIds),
        stillWanted: () => {
          changed = ifStill !== undefined && !ifStill()
          return !changed
        },
        ...(proofOf ? { proof: proofOf(sessionIds) } : {})
      })
      .catch((error: unknown) => {
        console.warn('[chat-delete] the chat store refused the delete', error)
        return false
      })
    if (!forgotten) {
      // Asked once more: the writer itself refuses when the proof no longer stands.
      return changed || ifStill?.() === false ? 'changed' : 'refused'
    }
    // Lists, usage-limit stops and phones read the status feed, which would keep the rows.
    host.mutations.removeStatus(
      records.map(({ sessionId, provider }) => ({ sessionId, agent: provider }))
    )
    return 'forgotten'
  })
}

/** Pauses the queue before stopping the provider so stopping a turn cannot dispatch it. Mail, automation
 *  and connector cards are withdrawn, which settles their senders; a person's text has no other copy,
 *  so it stays, paused, until the delete commits. */
async function holdQueuedFollowUpsForDelete(host: ChatHost, sessionId: string): Promise<void> {
  await withdrawUnsettledQueuedMessages(host, sessionId, {
    before: (journal) =>
      holdClosedStructuredAgentSessionSends(host.deps, sessionId, journal, { mark: 'always' }),
    matches: (card) => !queuedByPersonInOrca(card) || card.body.connectorDelivery !== undefined
  })
}

/** Stops each session of the chat, holding queued follow-ups first and covering unopened kept Codex runs,
 *  and closes its tab in every person's list on every client: a deleted chat can't stay open anywhere.
 *  An unattended delete stops no open chat: it finds one and gives up. */
async function stopChat(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  records: readonly AgentSessionRecord[],
  ifStill?: () => boolean
): Promise<'stopped' | 'failed' | 'changed'> {
  const isOpen = (sessionId: string): boolean =>
    host.hasSession(sessionId) ||
    host.tabs.isSessionTabVisible(sessionId) ||
    runtime.parts.chats.chatTabPeople(sessionId).length > 1
  if (ifStill && (records.some(({ sessionId }) => isOpen(sessionId)) || !ifStill())) {
    return 'changed'
  }
  // An unattended delete holds no queue: a chat loaded since the check above is someone's again.
  for (const { sessionId } of ifStill ? [] : records) {
    if (host.hasSession(sessionId) && !host.deps.store.chatMove(sessionId)) {
      await holdQueuedFollowUpsForDelete(host, sessionId)
    }
  }
  for (const record of records) {
    const { sessionId } = record
    if (isOpen(sessionId)) {
      // Opened while an earlier session of the chat was being stopped.
      if (ifStill) {
        return 'changed'
      }
      if (record.provider === 'codex') {
        const rootThreadIds = codexRootThreadIds(host.deps.store.getRecord(sessionId) ?? record)
        await host.serialize(sessionId, async () => {
          await host.deps.adapter.prepareChatDelete?.(sessionId, rootThreadIds)
        })
      }
      const closed = await closeStructuredAgentSessionChild(sessionId, {
        evictedBy: 'chat-delete',
        runtime,
        chatGone: true,
        skipBotHandover: true
      })
      if (!closed.stopped) {
        console.warn('[chat-delete] could not stop the chat', closed.reason)
        return 'failed'
      }
    }
    if (record.provider === 'codex') {
      const current = host.deps.store.getRecord(sessionId) ?? record
      if (
        (providerRelayPlacedRun(current) || keptProviderRelay(sessionId)) &&
        !(await stopKeptAgent(current))
      ) {
        console.warn('[chat-delete] could not stop a kept Codex chat', sessionId)
        return 'failed'
      }
    }
  }
  return 'stopped'
}

/** A teammate's Home deletes like any chat; its pointer goes too, by the whole /clear chain read
 *  before the delete, so their next open starts a new one. */
async function forgetDeletedHome(
  runtime: OrcaRuntimeService,
  bot: Bot,
  records: readonly AgentSessionRecord[]
): Promise<void> {
  const deleted = new Set(records.map((record) => record.sessionId))
  if (withoutBotHome(bot, deleted).shares === bot.shares) {
    return
  }
  await runtime.parts.bots.records
    .update(bot.id, (saved) => withoutBotHome(saved, deleted))
    .catch((error: unknown) => console.warn('[chat-delete] could not forget a deleted Home', error))
}

/** Deletes the chat `sessionId` belongs to, stopping it first when it runs. */
export async function deleteOrcaChat(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<OrcaChatDeleteResult> {
  const result = await deleteChat(runtime, sessionId)
  // Only an unattended delete gives up on a change.
  return result.outcome === 'changed' ? { outcome: 'refused', reason: 'unavailable' } : result
}

/** Deletes a chat no one asked to delete just now: only while it is closed and `ifStill` holds, asked
 *  again inside its lanes right before the commit; the writer then checks the proof `ifStill`
 *  was read from in the commit itself. */
export function deleteOrcaChatIfStill(
  runtime: OrcaRuntimeService,
  sessionId: string,
  ifStill: () => boolean,
  proofOf?: ForgetProofOf
): Promise<OrcaChatUnattendedDeleteResult> {
  return deleteChat(runtime, sessionId, ifStill, proofOf)
}

async function deleteChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  ifStill?: () => boolean,
  proofOf?: ForgetProofOf
): Promise<OrcaChatUnattendedDeleteResult> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return { outcome: 'refused', reason: 'unavailable' }
  }
  const chat = chatLineage(host, sessionId)
  if (!chat) {
    return { outcome: 'refused', reason: 'not-found' }
  }
  // A group room routes its messages to each member's session, so a member's chat isn't one to delete.
  if (chat.records.some((record) => isBotGroupMemberSession(record.sessionId))) {
    return { outcome: 'refused', reason: 'group' }
  }
  const bot = botOfSession(runtime.parts.bots.records, chat.root)
  // A managed agent's live Home is where its mail and connectors land; it is not deleted.
  if (chat.records.some((record) => record.sessionId === bot?.chatSessionId)) {
    return { outcome: 'refused', reason: 'home' }
  }
  const chatTitle =
    chat.records.findLast((record) => record.conversationName)?.conversationName ?? null
  // Before any stop, so a refused delete never interrupts a worker's turn.
  if (ownsOpenDispatch(host, chat.records)) {
    return { outcome: 'refused', reason: 'workers' }
  }
  let committed: Commit = 'reopened'
  for (let attempt = 0; attempt < STOP_ATTEMPTS && committed === 'reopened'; attempt++) {
    const stopped = await stopChat(runtime, host, chat.records, ifStill)
    if (stopped === 'failed') {
      return { outcome: 'refused', reason: 'unavailable' }
    }
    committed =
      stopped === 'changed'
        ? 'changed'
        : await commitChatDeletion(host, chat.root, chat.records, ifStill, proofOf)
    // Reopened: only the user's Delete stops it again.
    if (committed === 'reopened' && ifStill) {
      committed = 'changed'
    }
  }
  if (committed === 'changed') {
    return { outcome: 'changed' }
  }
  if (committed !== 'forgotten') {
    return { outcome: 'refused', reason: committed === 'worker' ? 'workers' : 'unavailable' }
  }
  for (const record of chat.records) {
    runtime.parts.events.mobileNotifications.reconcileStructuredQuestionAttention(
      record.location,
      record.sessionId,
      null
    )
  }
  // Share one lookup only within synchronous cleanup. Handover can change Run bindings.
  let db: OrchestrationDb | null | undefined
  const cleanup = {
    getExistingOrchestrationDb: () => {
      if (db === undefined) {
        db = runtime.parts.orchestration.getExistingOrchestrationDb()
      }
      return db
    }
  }
  // What it asked agents on paired computers is withdrawn: no one is left to read the answers.
  withdrawClientAsksOf(
    cleanup,
    chat.records.map((record) => `${ORCA_SESSION_ADDRESS_PREFIX}${record.sessionId}`)
  )
  if (bot) {
    await forgetDeletedHome(runtime, bot, chat.records)
    const currentBot = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id) ?? bot
    await handOverBotChatToHome(runtime, currentBot, {
      sessionIds: chat.records.map((r) => r.sessionId),
      chatId: chat.root,
      chatTitle,
      reason: 'deleted'
    })
    db = undefined
  }
  for (const record of chat.records) {
    // It never reads for its Runs again: their open worker asks are told now.
    // After a bot handover no Run is bound here, so this only covers an early return.
    retireChatRuns(cleanup, record.sessionId)
    // An agent the terminal host still keeps for it (or its kept output) goes with it.
    dropListedProviderRelay(record.sessionId)
    dropMcpAppModelContext(record.sessionId)
  }
  // Remove Orca-owned per-chat files sequentially in the background to bound filesystem concurrency.
  void (async () => {
    for (const record of chat.records) {
      await forgetHostChatFiles(host, record).catch(() => {})
    }
  })()
  if (bot) {
    for (const record of chat.records) {
      // Mail it never read goes unanswered, and its senders hear so.
      await dropUnreadBotRequests(runtime, bot.id, 'chat-deleted', record.sessionId)
    }
  }
  return { outcome: 'deleted' }
}
