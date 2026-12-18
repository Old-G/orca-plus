// Router v3 T4: the no-chat step wired to Orca+ — a background chat in the project's workspace (HQ's own
// for the dispatcher), Claude's free limit from the rate-limit reading, sends in router_sends.
import { hqRouterAdmission, requireCurrentRoute } from './hq-router-guard'
import { claudeActiveFreePercent } from '../../shared/claude-limit-guard'
import { HQ_ROUTER_NO_CHAT_MIN_FREE } from '../../shared/hq-router-fallback'
import { hqIntakeHasNoSlackMessage } from '../../shared/hq-slack-intake'
import type { Store } from '../persistence/loading-store/store'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  CLAUDE_BACKGROUND_READING_MAX_AGE_MS,
  claudeBackgroundAllows
} from '../claude-limit-guard/claude-background-gate'
import { newMarkChatDeps } from './hq-new-mark-chat-deps'
import type { HqRouterNoChatDeps } from './hq-router-fallback'

export function hqRouterNoChatDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  rateLimits: Pick<RateLimitService, 'usageReading'>
): HqRouterNoChatDeps {
  return {
    // Why (T11, owner 04.12): the owner opens the new chat himself; only an explicit true starts one.
    autoOn: () => store.getSettings().hqRouterNoChatAuto === true,
    // Why (Codex R1): a DM burst starts a chat by itself — not after the owner turned the router off.
    routerOn: () => (store.getSettings().hqRouter ?? 'trial') !== 'off',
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
      const reading = rateLimits.usageReading('claude')
      // Why: an old or failed reading says nothing about the limit now.
      if (
        !reading ||
        reading.status !== 'ok' ||
        Date.now() - reading.updatedAt > CLAUDE_BACKGROUND_READING_MAX_AGE_MS
      ) {
        return null
      }
      return claudeActiveFreePercent(
        reading,
        settings.activeClaudeManagedAccountIdsByRuntime?.host ??
          settings.activeClaudeManagedAccountId ??
          null
      )
    },
    minFree: () => store.getSettings().hqRouterNoChatMinFree ?? HQ_ROUTER_NO_CHAT_MIN_FREE,
    start: async (repoId, prompt, card) => {
      const chats = newMarkChatDeps(store, runtime, card)
      const allowed = () =>
        hqRouterAdmission(
          runtime,
          () => store.getSettings().hqPath,
          card,
          'start',
          undefined,
          repoId
        )
      if (!(await allowed())) {
        return null
      }
      const workspace = chats.workspaceFor(repoId)
      if (!workspace) {
        return null
      }
      const launched = await chats.launch(workspace.worktreeId)
      if (!launched.ok || !(await chats.limit(launched.sessionId))) {
        return null
      }
      const admission = await allowed()
      if (
        !admission ||
        !(await chats.deliver(launched.sessionId, prompt, () =>
          requireCurrentRoute(admission, () => store.getSettings().hqRouter !== 'off')
        ))
      ) {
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
    markAuto: (key) => runtime.pulseRouter().unmarkAutoRoute(key, true),
    rewriteOutcome: (key, input) => runtime.pulseRouter().rewriteAutoOutcome(key, input),
    now: Date.now
  }
}
