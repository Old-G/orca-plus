// Router v3 T4: the no-chat step wired to Orca+ — a background chat in the project's workspace (HQ's own
// for the dispatcher), Claude's free limit from the rate-limit reading, sends in router_sends.
import { projectLeadPrompt, withProjectLead } from './hq-project-lead'
import { heldLeadLine, projectOfCard, type HeldLead } from './hq-project-lead-held'
import { canReceiveProjectIntake, projectChats } from './hq-project-launch'
import { hqRouterAdmission } from './hq-router-guard'
import { claudeActiveFreePercent } from '../../shared/claude-limit-guard'
import { HQ_ROUTER_NO_CHAT_MIN_FREE } from '../../shared/hq-router-fallback'
import { hqFeedMechanical } from '../../shared/hq-feed-mode'
import { hqLedgerMode } from '../../shared/hq-ledger-mode'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { intakeTurn } from './hq-intake-turn'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import { HQ_INTAKE_WINDOW_MS } from './hq-slack-intake'
import { redactSecretLike } from '../../shared/crash-reporting/crash-report-redaction'
import {
  hqIntakePrompt,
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
import { projectLeadStop } from './hq-project-lead-stop'
import { hqRouterUntouched } from './hq-router-untouched'
import { hqRouterInDelivery } from './hq-router-in-delivery'
import { hqRouterHqAppend } from './hq-router-hq-append'
import {
  HqRouterStopError,
  hqRouterRefusal,
  hqRouterUnsettled,
  type HqRouterPending,
  type HqRouterRefused,
  type HqRouterStarted
} from './hq-router-start-result'
import type { HqRouterStop } from '../../shared/hq-router-stop'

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
  const unavailable = (card: HqIntake): HqRouterStop | null => {
    const floor = triageSince()
    if (floor === null) {
      return 'review-off'
    }
    if (card.at < floor || card.at > Date.now()) {
      return 'too-old'
    }
    return hqRouterUntouched(runtime, card, floor) ? null : 'handled'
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
      const stopped = (): HqRouterStop | null => {
        const settings = store.getSettings()
        if (card.channel === 'clickup' && currentSource?.() !== true) {
          return 'source-changed'
        }
        if (settings.hqPath !== path) {
          return 'hq-moved'
        }
        if (settings.hqRouter === 'off') {
          return 'router-off'
        }
        if (review) {
          return unavailable(card)
        }
        if (settings.hqRouterNoChatAuto !== true) {
          return 'auto-off'
        }
        // Why: a retry comes after the card was up, so the owner may have sent it himself meanwhile.
        return hqRouterUntouched(runtime, card, Date.now() - HQ_INTAKE_WINDOW_MS) ? null : 'handled'
      }
      const early = stopped()
      if (early) {
        return { refused: early }
      }
      if (review && redactSecretLike(prompt) !== prompt) {
        return { refused: 'secret' }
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
      const late = stopped() ?? (admission ? null : 'unverified')
      if (!admission || late) {
        return { refused: late ?? 'unverified' }
      }
      const requireCurrent = (sameDestination: () => boolean) => {
        const stop = stopped()
        if (stop) {
          throw new HqRouterStopError(stop)
        }
        if (!admission.current() || !sameDestination()) {
          throw new HqRouterStopError('changed')
        }
      }
      const resolve = () => projectOfCard(store, runtime, admission, card)
      const project = resolve()
      let workspace = chats.workspaceFor(project?.repoId ?? null)
      if (repoId && project?.repoId !== repoId) {
        return { refused: 'project-unsure' }
      }
      if (!workspace) {
        return { refused: 'no-workspace' }
      }
      const bind = (sessionId: string) => {
        if (!hqIntakeHasNoSlackMessage(card)) {
          try {
            runtime.pulseSetConversationChat(
              `slack:${card.channel}:${card.threadTs ?? card.ts}`,
              sessionId
            )
          } catch (error) {
            console.warn('[hq-router] Could not bind the accepted message', error)
          }
        }
      }
      let held: HeldLead | undefined
      if (project) {
        const { worktreeId } = workspace
        if (store.getRepo(project.repoId)?.path === path) {
          return { refused: 'hq-repo' }
        }
        const place = async (
          heir?: string
        ): Promise<HqRouterStarted | HqRouterPending | HqRouterRefused | { held: HeldLead }> => {
          const leads = await projectChats(runtime, store, {
            repoId: project.repoId,
            project: project.name,
            room: admission.room
          })
          const forward = hqIntakePrompt(
            { ...card, route: undefined },
            { projectName: project.name, note: '', triage: true }
          )
          const instruction = projectLeadPrompt(project.name, admission.room, forward)
          if (redactSecretLike(instruction) !== instruction) {
            return { refused: 'secret' as const }
          }
          let lead = leads.find()
          if (heir && lead?.sessionId !== heir) {
            return { refused: 'changed' as const }
          }
          if (lead && !canReceiveProjectIntake(lead.sessionId)) {
            const stop = projectLeadStop(lead.sessionId)
            if (review && stop === 'lead-permission') {
              return { held: { project: project.name, chat: lead.sessionId } }
            }
            return { refused: stop }
          }
          const launched = !lead
          const chosen = lead?.sessionId
          const validate = () =>
            requireCurrent(
              () =>
                resolve()?.repoId === project.repoId &&
                chats.workspaceFor(project.repoId)?.worktreeId === worktreeId &&
                (!lead || canReceiveProjectIntake(lead.sessionId)) &&
                leads.find()?.sessionId === lead?.sessionId
            )
          // Why (22.12): the lead changed before anything was sent, so its recorded successor takes it, once.
          const successor = (stop: unknown) => {
            const next = !heir && chosen ? runtime.pulseRouter().liveChat(chosen) : chosen
            return stop instanceof HqRouterStopError && stop.stop === 'changed' && next !== chosen
              ? next
              : undefined
          }
          let result: Awaited<ReturnType<typeof intakeTurn>>
          try {
            result = await intakeTurn(runtime, {
              card,
              scope: admission.scope,
              prompt: instruction,
              settleReceipt: true,
              validate,
              discardUnused: leads.discard,
              target:
                lead?.sessionId ??
                (async () => {
                  lead = await leads.launch()
                  return lead
                })
            })
          } catch (error) {
            const next = successor(error)
            if (next) {
              return place(next)
            }
            throw error
          }
          if (result.state !== 'accepted') {
            const next = result.state === 'refused' ? successor(result.stopped) : undefined
            if (next) {
              return place(next)
            }
            return hqRouterUnsettled(result, launched, project)
          }
          bind(result.sessionId)
          return { sessionId: result.sessionId, title: `Lead · ${project.name}`, project }
        }
        const placed = await withProjectLead(project.repoId, () => place()).catch(hqRouterRefusal)
        if (!('held' in placed)) {
          return placed
        }
        held = placed.held
        // Why: the owner's mode on that lead is a rule, so HQ sorts the message (owner 18.12, 22.12).
        workspace = chats.workspaceFor(null)
        if (!workspace) {
          return { refused: 'no-workspace' }
        }
      }
      const worktreeId = workspace.worktreeId
      const validate = () =>
        requireCurrent(() => chats.workspaceFor(null)?.worktreeId === worktreeId)
      const discardUnused = (chat: { sessionId: string; tabId?: string }) =>
        closeUnusedRouterChat(runtime, store, worktreeId, chat.sessionId, chat.tabId).catch(
          (error: unknown) => console.warn('[hq-router] Unused chat kept', error)
        )
      const result = await intakeTurn(runtime, {
        settleReceipt: true,
        discardUnused,
        card,
        scope: admission.scope,
        prompt: `${prompt}\nVerified source room: ${JSON.stringify(admission.room)}.${held ? `\n${heldLeadLine(held)}` : ''}`,
        validate,
        target: async () => {
          const launch = await launchHqBackgroundChat(runtime, { kind: 'existing', worktreeId })
          if (!launch.ok) {
            throw new HqRouterStopError(launch.opened ? 'launch-elsewhere' : 'launch')
          }
          if (launch.worktreeId !== worktreeId) {
            throw new HqRouterStopError('launch-elsewhere')
          }
          if (!(await limitHqChatToAuto(launch.sessionId, 'hq-router'))) {
            await discardUnused(launch)
            throw new HqRouterStopError('permission')
          }
          return { sessionId: launch.sessionId, tabId: launch.tabId }
        }
      }).catch(hqRouterRefusal)
      if ('refused' in result) {
        return result
      }
      if (result.state !== 'accepted') {
        const unsettled = hqRouterUnsettled(result, true)
        return held && 'pending' in unsettled
          ? { ...unsettled, insteadOf: 'lead-permission' }
          : unsettled
      }
      bind(result.sessionId)
      return {
        sessionId: result.sessionId,
        title: 'HQ dispatcher',
        ...(held ? { insteadOf: 'lead-permission' as const } : {})
      }
    },
    ...hqRouterInDelivery(runtime),
    append: hqRouterHqAppend(store, runtime, unavailable),
    sends: (key) => runtime.pulseRouter().sends(key),
    recordSend: (key, chat, at) => runtime.pulseRouter().recordSend(key, chat, at),
    markAuto: (key) => runtime.pulseRouter().unmarkAutoRoute(key, true),
    rewriteOutcome: (key, input) => runtime.pulseRouter().rewriteAutoOutcome(key, input),
    now: Date.now
  }
}
