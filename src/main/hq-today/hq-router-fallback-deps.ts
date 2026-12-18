// Router v3 T4: the no-chat step wired to Orca+ — a background chat in the project's workspace (HQ's own
// for the dispatcher), Claude's free limit from the rate-limit reading, sends in router_sends.
import { hqRouterAdmission, requireCurrentRoute } from './hq-router-guard'
import { claudeActiveFreePercent } from '../../shared/claude-limit-guard'
import { HQ_ROUTER_NO_CHAT_MIN_FREE } from '../../shared/hq-router-fallback'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { hqLedgerMode } from '../../shared/hq-ledger-mode'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { hqSameExternalMessage } from '../../shared/hq-intake-external'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { intakeTurn } from './hq-intake-turn'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import { hqIntakeMessages } from './hq-router-taken'
import { hqRouterLogKey } from './hq-intake-close-route'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import {
  HQ_INTAKE_KIND,
  hqIntakeKey,
  readHqIntake,
  hqIntakeHasNoSlackMessage,
  type HqIntake
} from '../../shared/hq-slack-intake'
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
  rateLimits: Pick<RateLimitService, 'usageReading'> &
    Partial<Pick<RateLimitService, 'requestUsageReading'>>
): HqRouterNoChatDeps {
  const since = Date.now()
  const triageSince = () => {
    const settings = store.getSettings()
    return settings.hqRouter !== 'off' &&
      settings.hqRouterNoChatAuto !== false &&
      settings.hqChatsView !== false &&
      hqFeedMechanical(settings) &&
      hqLedgerMode(settings) === 'on'
      ? Math.max(since, Date.now() - 2 * 60 * 60_000)
      : null
  }
  const available = (card: HqIntake) => {
    const floor = triageSince()
    if (floor === null || card.at < floor || card.at > Date.now()) {
      return false
    }
    const router = runtime.pulseRouter()
    const keys = new Set([hqIntakeKey(card)])
    for (const message of hqIntakeMessages(card)) {
      const key = hqRouterLogKey(message)
      if (router.ownerChoice(key) || router.ownerClosedAuto(key) || router.sends(key).length) {
        return false
      }
      keys.add(hqIntakeKey(message))
    }
    if (
      card.channel === 'clickup' &&
      card.permalink &&
      runtime
        .pulseListWaitingReplyClaims(floor)
        .some((claim) => hqSameExternalMessage(card.permalink!, claim.link))
    ) {
      return false
    }
    return !runtime.pulseListInbox(true, { kind: HQ_INTAKE_KIND, since: floor }).some((item) => {
      if (!item.dedupeKey || !keys.has(item.dedupeKey)) {
        return false
      }
      const live = readHqIntake(item.refId)
      return (
        item.doneAt !== null ||
        !live ||
        !!(
          live.sent ||
          live.taken ||
          live.waitingReview ||
          live.notMine?.length ||
          live.deliveryPending
        ) ||
        (card.channel === 'clickup' &&
          (card.sourceAccount !== live.sourceAccount ||
            card.sourceScope !== live.sourceScope ||
            live.text !== card.text ||
            live.permalink !== card.permalink))
      )
    })
  }
  return {
    triageSince,
    // Why (T11, owner 04.12): the owner opens the new chat himself; only an explicit true starts one.
    autoOn: () => store.getSettings().hqRouterNoChatAuto === true,
    // Why (Codex R1): a DM burst starts a chat by itself — not after the owner turned the router off.
    routerOn: () => (store.getSettings().hqRouter ?? 'trial') !== 'off',
    hqRepoId: () => {
      const hq = store.getSettings().hqPath
      return store.getRepos().find((repo) => !!hq && repo.path === hq)?.id ?? null
    },
    gone: (chat) => {
      const session = runtime.pulseGetSession(chat)
      return !session || hqSessionClosed(session)
    },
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
        rateLimits.requestUsageReading?.('claude', {
          notWithinMs: CLAUDE_BACKGROUND_READING_MAX_AGE_MS
        })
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
    start: async (repoId, prompt, card, currentSource) => {
      const review = repoId === null
      const path = store.getSettings().hqPath
      const active = () =>
        (card.channel !== 'clickup' || currentSource?.() === true) &&
        store.getSettings().hqPath === path &&
        store.getSettings().hqRouter !== 'off' &&
        (review ? available(card) : store.getSettings().hqRouterNoChatAuto === true)
      if (!active() || (review && redactSecretLike(prompt) !== prompt)) {
        return null
      }
      const chats = newMarkChatDeps(store, runtime, card)
      const allowed = () =>
        hqRouterAdmission(
          runtime,
          () => store.getSettings().hqPath,
          card,
          review ? 'triage' : 'start',
          undefined,
          repoId
        )
      const admission = await allowed()
      const workspace = chats.workspaceFor(repoId)
      if (!admission || !workspace || !active()) {
        return null
      }
      const worktreeId = workspace.worktreeId
      const validate = () =>
        requireCurrentRoute(
          admission,
          () => active() && chats.workspaceFor(repoId)?.worktreeId === worktreeId
        )
      const discardUnused = (chat: { sessionId: string; tabId?: string }) =>
        closeUnusedRouterChat(runtime, store, worktreeId, chat.sessionId, chat.tabId).catch(
          (error: unknown) => console.warn('[hq-router] Unused chat kept', error)
        )
      const result = await intakeTurn(runtime, {
        discardUnused,
        card,
        scope: admission.scope,
        prompt: review
          ? `${prompt}\nVerified source room: ${JSON.stringify(admission.room)}.`
          : prompt,
        validate,
        target: async () => {
          const launch = await launchHqBackgroundChat(runtime, { kind: 'existing', worktreeId })
          if (!launch.ok || launch.worktreeId !== worktreeId) {
            return null
          }
          const limited = review
            ? await limitHqChatToAuto(launch.sessionId, 'hq-router')
            : await chats.limit(launch.sessionId)
          if (!limited) {
            await discardUnused(launch)
            return null
          }
          return { sessionId: launch.sessionId, tabId: launch.tabId }
        }
      })
      if (result.state !== 'accepted') {
        return null
      }
      // Why not bindChoice: the router chose, not the owner — the thread follows the chat as a hint only.
      if (!hqIntakeHasNoSlackMessage(card)) {
        runtime.pulseSetConversationChat(
          `slack:${card.channel}:${card.threadTs ?? card.ts}`,
          result.sessionId
        )
      }
      return {
        sessionId: result.sessionId,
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
