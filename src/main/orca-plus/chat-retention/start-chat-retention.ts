// Custom build (chat-retention): a chat silent for 14 days is deleted — a while after start, then
// hourly, in the installed app only. Here the host's facts are gathered for the run.
import { app } from 'electron'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { deleteOrcaChatIfStill } from '../../native-chat/chat-deletion/orca-chat-delete'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { keptProviderRelay } from '../../provider-relay/app-provider-relays'
import { hqChatSessionOf } from '../../hq-sessions/hq-session-live'
import { chatPulseHold, chatQuestionHold } from './chat-pulse-hold'
import { chatRetentionSwitch, loadChatArchiveCheck } from './chat-retention-config'
import { runChatRetention, type ChatRetentionReads } from './chat-retention-run'
import { chatRuns, retentionChats, type ChatRetentionChat } from './chat-retention-selection'
import type { JournalChatRetentionHead } from '../../native-chat/agent-session-journal/chat-reads/journal-chat-retention-read'

const FIRST_AFTER_MS = 10 * 60_000
const EVERY_MS = 60 * 60_000
// Why: each delete reads the whole chat list on main; this leaves the app its frames.
const AFTER_DELETE_MS = 500

/** Chats a saved tab shows, on any host, sleeping tabs included. */
function savedTabChats(store: Store): Set<string> {
  const sessions = [
    store.getWorkspaceSession(),
    ...store.getWorkspaceSessionHostIds().map((hostId) => store.getWorkspaceSession(hostId))
  ]
  return new Set(
    sessions.flatMap((session) =>
      Object.values(session.unifiedTabs ?? {})
        .flat()
        .flatMap(
          (tab) =>
            (tab.contentType === 'agent-session' && tab.entityId) || hqChatSessionOf(tab.id) || []
        )
    )
  )
}

/** Chats an enabled automation continues: the one it names, or its earlier runs' when it reuses them. */
function automationChats(store: Store): Set<string> {
  const enabled = store.listAutomations().filter((automation) => automation.enabled)
  const runs = store.listAutomationRunsByAutomation(
    enabled.filter((automation) => automation.reuseSession).map((automation) => automation.id)
  )
  return new Set([
    ...enabled.flatMap((automation) => automation.bot?.chat?.sessionId ?? []),
    ...[...runs.values()].flat().flatMap((run) => run.chatSessionId ?? [])
  ])
}

type HeadsOf = (sessionIds: readonly string[]) => [string, JournalChatRetentionHead][]

async function openReads(
  store: Store,
  runtime: OrcaRuntimeService,
  archiveIndex: string | null
): Promise<ChatRetentionReads & { headsOf: HeadsOf }> {
  const archived = loadChatArchiveCheck(archiveIndex)
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    throw new Error('the chat store is not writable')
  }
  const records = host.deps.store
  let heads = new Map<string, JournalChatRetentionHead>()
  const chatsOf = (sessionIds: readonly string[] | null): ChatRetentionChat[] => {
    const tabs = savedTabChats(store)
    const automations = automationChats(store)
    const starting = new Set(host.startingSessionIds())
    return retentionChats(
      sessionIds
        ? sessionIds.flatMap((id) => records.getRecord(id) ?? [])
        : records.listRecords('deletion'),
      createChatOrcaSessionIdResolver(),
      {
        journalActivityAt: (id) => heads.get(id)?.lastActivityAt ?? 0,
        queued: (id) => heads.get(id)?.queued === true,
        tab: (id) =>
          tabs.has(id) ||
          records.isSessionTabVisible(id) ||
          // Open with no tab: a bot's side chat waits for its thread.
          records.isSessionInBackground(id) ||
          // The owner is always listed; more means a teammate's tab holds it.
          runtime.parts.chats.chatTabPeople(id).length > 1,
        running: (id) => {
          const lease = records.getRecord(id)?.lease
          return chatRuns({
            loaded: host.hasSession(id) || starting.has(id),
            relay: keptProviderRelay(id),
            leased: lease?.claimStatus === 'live' && lease.ownerProcess !== null
          })
        },
        automation: (id) => automations.has(id),
        archived: (id) => archived(id, heads.get(id)),
        unreadable: (id) => records.isSessionUnreadable(id),
        exists: (id) => records.getRecord(id) !== null || records.isSessionUnreadable(id)
      }
    )
  }
  return {
    scan: async (sessionIds) => {
      const read = await host.deps.journalDatabase.readers.database({
        kind: 'chat-retention',
        sessionIds
      })
      if (read.kind !== 'chat-retention') {
        throw new Error('journal reader returned no chat heads')
      }
      heads = new Map(read.chats)
      return chatsOf(sessionIds)
    },
    reread: chatsOf,
    headsOf: (sessionIds) =>
      sessionIds.flatMap((id) => {
        const head = heads.get(id)
        return head ? [[id, head]] : []
      })
  }
}

export function startChatRetention(store: Store, runtime: OrcaRuntimeService): () => void {
  // Why packaged only: a dev build must never delete chats on its own.
  if (!app.isPackaged) {
    return () => {}
  }
  let running = false
  const run = async (): Promise<void> => {
    if (running) {
      return
    }
    running = true
    try {
      const settings = chatRetentionSwitch(app.getPath('userData'))
      let headsOf: HeadsOf = () => []
      const done = await runChatRetention({
        now: Date.now,
        pause: (deleted) =>
          new Promise((resolve) => setTimeout(resolve, deleted ? AFTER_DELETE_MS : 0)),
        enabled: settings.enabled,
        open: async () => {
          const reads = await openReads(store, runtime, settings.archiveIndex)
          headsOf = reads.headsOf
          return reads
        },
        hold: (chat) =>
          chat.sessionIds.some((id) => runtime.pulseChats().isPinned(id))
            ? 'pinned'
            : (chatPulseHold(runtime, new Set(chat.sessionIds)) ??
              chatQuestionHold(runtime.parts.orchestration, chat.sessionIds)),
        remove: (sessionId, ifStill) =>
          deleteOrcaChatIfStill(runtime, sessionId, ifStill, (sessionIds) => ({
            files: settings.files,
            heads: headsOf(sessionIds)
          })),
        runs: runtime.pulseChatRetention()
      })
      if (done) {
        console.log('[chat-retention] run', JSON.stringify(done))
      }
    } catch (error) {
      console.warn('[chat-retention] run failed', error)
    } finally {
      running = false
    }
  }
  const timers = [
    setTimeout(() => void run(), FIRST_AFTER_MS),
    setInterval(() => void run(), EVERY_MS)
  ]
  for (const timer of timers) {
    timer.unref?.()
  }
  return () => {
    for (const timer of timers) {
      clearTimeout(timer)
    }
  }
}
