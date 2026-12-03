// Router v3 T4: the no-chat step wired to Orca+ — a background chat in the project's workspace (HQ's own
// for the dispatcher), Claude's free limit from the rate-limit reading, sends in router_sends.
import { claudeActiveFreePercent } from '../../shared/claude-limit-guard'
import { HQ_ROUTER_NO_CHAT_MIN_FREE } from '../../shared/hq-router-fallback'
import { hqIntakeHasNoSlackMessage } from '../../shared/hq-slack-intake'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import type { HqRouterNoChatDeps } from './hq-router-fallback'

export function hqRouterNoChatDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  rateLimits: Pick<RateLimitService, 'usageReading'>
): HqRouterNoChatDeps {
  const chats = newMarkChatDeps(store, runtime)
  return {
    autoOn: () => store.getSettings().hqRouterNoChatAuto !== false,
    hqRepoId: () => {
      const hq = store.getSettings().hqPath
      return store.getRepos().find((repo) => !!hq && repo.path === hq)?.id ?? null
    },
    gone: (chat) => !runtime.pulseGetSession(chat),
    freePercent: () => {
      const settings = store.getSettings()
      // Why: the background pause means the limit is near its end, whatever the last reading said.
      if (!claudeBackgroundAllows('hq-router-no-chat')) {
        return null
      }
      return claudeActiveFreePercent(
        rateLimits.usageReading('claude'),
        settings.activeClaudeManagedAccountIdsByRuntime?.host ??
          settings.activeClaudeManagedAccountId ??
          null
      )
    },
    minFree: () => store.getSettings().hqRouterNoChatMinFree ?? HQ_ROUTER_NO_CHAT_MIN_FREE,
    start: async (repoId, prompt, card) => {
      const workspace = chats.workspaceFor(repoId)
      if (!workspace) {
        return null
      }
      const launched = await chats.launch(workspace.worktreeId)
      if (!launched.ok || !(await chats.limit(launched.sessionId))) {
        return null
      }
      if (!(await chats.deliver(launched.sessionId, prompt))) {
        return null
      }
      // Why not bindChoice: the router chose, not the owner — the thread follows the chat as a hint only.
      if (!hqIntakeHasNoSlackMessage(card)) {
        runtime.pulseSetConversationChat(
          `slack:${card.channel}:${card.threadTs ?? card.ts}`,
          launched.sessionId
        )
      }
      return {
        sessionId: launched.sessionId,
        title: repoId ? `New chat in ${workspace.name}` : 'HQ dispatcher'
      }
    },
    sends: (key) => runtime.pulseRouter().sends(key),
    recordSend: (key, chat, at) => runtime.pulseRouter().recordSend(key, chat, at),
    rewriteOutcome: (key, input) => runtime.pulseRouter().rewriteAutoOutcome(key, input),
    now: Date.now
  }
}
