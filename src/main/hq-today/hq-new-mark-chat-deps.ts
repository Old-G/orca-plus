// Custom build (hq-router two marks): what starting a chat for a 🆕 mark needs from Orca+.
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { canLaunchIntake, intakeTurn } from './hq-intake-turn'
import { launchHqBackgroundChat, openHqChatWithFullAccess } from './hq-background-chat'
import { hqIntakeLaunchMark } from './hq-intake-light-launch'
import { hqIntakeCloseRoute } from './hq-intake-close-route'
import type { HqNewMarkChatDeps } from './hq-new-mark-chat'

export function bindNewMarkChat(
  runtime: OrcaRuntimeService,
  card: HqIntake,
  sessionId: string,
  now: number
): void {
  const router = runtime.pulseRouter()
  hqIntakeCloseRoute(card, sessionId, {
    setConversationChat: (key, chat) => runtime.pulseSetConversationChat(key, chat),
    bindChoice: (input) => router.bindChoice(input),
    // Router v4 T2: the router started this chat for the 🆕, so it is not the owner's choice.
    logChoice: (key, chat, at) => router.logChoice(key, chat, at, 'router'),
    now
  })
}

/** The project's workspace (HQ's own when none), a background chat, and the thread binding. */
export function newMarkChatDeps(
  store: Store,
  runtime: OrcaRuntimeService,
  intake: HqIntake
): HqNewMarkChatDeps {
  return {
    workspaceFor: (repoId) => {
      const hq = store.getSettings().hqPath
      const repo = repoId
        ? store.getRepo(repoId)
        : store.getRepos().find((entry) => !!hq && entry.path === hq)
      return repo && !repo.connectionId
        ? { worktreeId: getRepoMainWorktreeId(repo), name: repo.displayName }
        : null
    },
    launch: async (worktreeId) =>
      canLaunchIntake(runtime, intake)
        ? launchHqBackgroundChat(
            runtime,
            { kind: 'existing', worktreeId },
            {
              intakeMark: hqIntakeLaunchMark(store, worktreeId)
            }
          )
        : { ok: false as const, error: 'An earlier delivery is still awaiting confirmation.' },
    limit: (sessionId) => openHqChatWithFullAccess(sessionId, 'hq-router', { runtime, store }),
    deliver: async (sessionId, prompt, validate) => {
      const scope = intake.route?.scope
      if (!scope || !validate) {
        return false
      }
      const result = await intakeTurn(runtime, {
        card: intake,
        settleReceipt: true,
        target: sessionId,
        scope,
        prompt,
        validate
      })
      return result.state === 'accepted'
    },
    bind: (card, sessionId) => bindNewMarkChat(runtime, card, sessionId, Date.now())
  }
}
