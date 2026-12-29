// Custom build (hq-owner-words, T44): what carrying the owner's words to a chat needs from Orca+.
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { listHqProjectPages } from '../hq-project-pages/hq-project-pages'
import { hqChatTabIds } from '../hq-sessions/hq-session-live'
import { launchHqBackgroundChat, openHqChatWithFullAccess } from '../hq-today/hq-background-chat'
import { textOfBlocks } from '../native-chat/auto-effort/launch-briefs'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  permissionTurnState,
  withdrawPermissionTurn
} from '../orca-plus/outgoing-approval/permission-turn-state'
import {
  setSendCondition,
  tookNoMessage
} from '../native-chat/agent-session-wire/delivery/structured-agent-session-send-condition'
import { closeHqNativeChat } from '../claude-handoff/claude-handoff-close-chat'
import { chatFolderGone } from '../orca-plus/waiting-replies/chat-folder-gone'
import { submitNativeTurn } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { phonePaired } from '../runtime/rpc/server/runtime-rpc-device-key-registration'
import { mainProcessState } from '../startup/main-process-state'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { createHqOwnerWords } from './hq-owner-words'
import { guardSavedNotes, refusalProof, wordsStanding } from './hq-owner-words-attempt'
import {
  decideHqOwnerWordsDraft,
  phoneHoldsHqOwnerWordsDraft,
  provideHqOwnerWords,
  providePhoneDraftChats,
  undecidedHqOwnerWordsDraft
} from './hq-owner-words-registry'
import type { HqOwnerWordsDeps } from './hq-owner-words-types'
import type { hqThreadPulse } from './hq-thread-pulse'

// Why this sender: permission-turn-state withdraws only what `hq-chat-send` sent.
const SENDER = 'hq-chat-send'
const RETRY_MS = 10_000
const READY_MS = 2_000
/** Past this the pairings are not coming: their read failed, and the Mac's own words must still go. */
const PAIRINGS_WAIT_MS = 60_000

/** A text sent to a chat for the owner, by the id it was sent under. */
export const ownerTextInChat = {
  withdraw: withdrawPermissionTurn,
  standing: (sessionId: string, operationId: string) =>
    wordsStanding(async () => {
      const host = getStructuredAgentSessionHost()
      return host ? host.reads.sendAnswer(sessionId, operationId) : { kind: 'unreadable' }
    }),
  onlyWhile: setSendCondition,
  queuedText: async (sessionId: string, operationId: string) => {
    const opened = await getStructuredAgentSessionHost()?.conversation(sessionId)
    const card = await opened?.journal.queuedMessages.get(operationId)
    return card ? textOfBlocks(card.body) : null
  },
  newOperationId: () => mintAgentSessionOperationId(Date.now()),
  wait: () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, RETRY_MS).unref?.()
    })
}

export function registerHqOwnerWords(
  store: Store,
  runtime: OrcaRuntimeService,
  pulse: ReturnType<typeof hqThreadPulse>
): void {
  /** The project's main workspace on this Mac, else HQ's. */
  const workspaceFor = async (project: string | null): Promise<string> => {
    const hqPath = store.getSettings().hqPath ?? null
    // Why a failed read throws: an unread project list is not «no project».
    const page =
      project && hqPath
        ? (await listHqProjectPages(hqPath)).find((entry) => entry.slug === project)
        : undefined
    const repos = store.getRepos()
    const own = project
      ? repos.find((repo) => (page ? repo.id === page.repoId : repo.displayName === project))
      : undefined
    const repo =
      own && !own.connectionId ? own : repos.find((entry) => !!hqPath && entry.path === hqPath)
    if (!repo || repo.connectionId) {
      throw new Error('No workspace to open a chat in: add the HQ folder to Orca as a project.')
    }
    return getRepoMainWorktreeId(repo)
  }
  const records = () => runtime.parts.host.openedAgentSessionRecordStore()

  const openIn = async (worktreeId: string): Promise<string> => {
    const launched = await launchHqBackgroundChat(runtime, { kind: 'existing', worktreeId })
    if (!launched.ok) {
      throw new Error(`A new chat could not be started: ${launched.error}`)
    }
    return launched.sessionId
  }
  const setName = async (sessionId: string, name: string): Promise<void> => {
    await records()
      ?.compareAndSetConversationName(sessionId, name, null)
      .catch(() => null)
  }
  const chats = {
    deliver: async (sessionId, prompt, operationId) => {
      const host = getStructuredAgentSessionHost()
      if (!host?.deps.store.getRecord(sessionId)?.lease.runtimeFence) {
        return 'unavailable'
      }
      const outcome = await submitNativeTurn(sessionId, prompt, SENDER, operationId)
      if (!outcome) {
        return 'unavailable'
      }
      if (outcome.kind !== 'refused') {
        return 'taken'
      }
      return refusalProof(async () => host.reads.sendAnswer(sessionId, operationId))
    },
    state: permissionTurnState,
    ...ownerTextInChat,
    closeUntouched: async (sessionId) => {
      const host = getStructuredAgentSessionHost()
      const worktreeId = host?.deps.store.getRecord(sessionId)?.location.workspaceId
      return (
        !!host &&
        !!worktreeId &&
        (await tookNoMessage((await host.conversation(sessionId)).journal)) &&
        closeHqNativeChat(runtime, sessionId, worktreeId)
      )
    }
  } satisfies Partial<HqOwnerWordsDeps>

  providePhoneDraftChats({
    ...chats,
    openIn: async (worktreeId, name) => {
      const sessionId = await openIn(worktreeId)
      await setName(sessionId, name)
      return sessionId
    }
  })

  const deps: HqOwnerWordsDeps = {
    pulse,
    successor: pulse.deliverySession,
    openTabs: () => hqChatTabIds(store),
    canStart: (sessionId) => {
      const host = getStructuredAgentSessionHost()
      return !host || !chatFolderGone(host, sessionId)
    },
    open: async (project) => openIn(await workspaceFor(project)),
    prepare: async (sessionId, name) => {
      // Why: the name is written last, so a named chat is set up; its permission may be the owner's now.
      if (records()?.getRecord(sessionId)?.conversationName?.trim()) {
        return
      }
      await openHqChatWithFullAccess(sessionId, SENDER, { runtime, store })
      await setName(sessionId, name)
    },
    ...chats,
    decide: decideHqOwnerWordsDraft,
    undecided: undecidedHqOwnerWordsDraft,
    phoneHolds: (phone, draftId) =>
      phone.seal === undefined
        ? phonePaired(
            mainProcessState.core.runtimeRpc?.getDeviceRegistry(),
            phone.deviceId,
            phone.pairedAt
          )
        : phoneHoldsHqOwnerWordsDraft(phone, draftId),
    name: (sessionId) => records()?.getRecord(sessionId)?.conversationName?.trim() || null,
    now: Date.now
  }
  try {
    guardSavedNotes(deps, () => mainProcessState.core.runtimeRpc?.pairedDevicesSettled() ?? false)
  } catch (error) {
    console.warn('[hq-owner-words] saved notes could not be read at start:', error)
  }
  const words = createHqOwnerWords(deps)
  provideHqOwnerWords(words)

  const startedAt = Date.now()
  const ready = setInterval(() => {
    // Why the pairings too: without them a phone's saved note is refused for good.
    const pairings =
      mainProcessState.core.runtimeRpc?.getDeviceRegistry() ||
      Date.now() - startedAt >= PAIRINGS_WAIT_MS
    if (pairings && getStructuredAgentSessionHost()) {
      clearInterval(ready)
      words.resume()
    }
  }, READY_MS)
  ready.unref?.()
}
