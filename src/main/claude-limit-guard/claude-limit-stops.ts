// Custom build (claude-limit-guard): Claude agents whose turn ended on a usage limit or a rejected
// sign-in, and the one nudge (Esc + a continue prompt) each gets once another account is active, the
// limit lifted, or the owner fixed the sign-in.
import {
  claudeUsageIsUnderLimit,
  claudeLimitStopIsAuth,
  claudeLimitStopOnBaseSignIn,
  type ClaudeLimitStopReason,
  type ClaudeLimitStoppedAgent
} from '../../shared/claude-limit-guard'
import { claudeSignInVerdict } from '../claude/structured/journal/claude-auth-error-classification'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { createClaudeNetworkStops, isClaudeTransientStopFrame } from './claude-network-stops'
import type {
  ClaudeLimitHookEvent,
  ClaudeLimitStopsDeps,
  ClaudeTerminalMove
} from './claude-limit-stops-deps'
import { createClaudeStopAccounts } from './claude-stop-accounts'
import {
  isClaudeProgressFrame,
  isClaudeSentMessageFrame,
  nativeSignInVerdict,
  nativeStopReason,
  type ClaudeLimitNativeFrame
} from './claude-limit-frames'

export { isClaudeAuthStopFrame, isClaudeLimitStopFrame } from './claude-limit-frames'

// Why: a stop whose limit is not really lifted (org spend cap, stale reading) would stop again;
// one retry per window keeps that from turning into a loop.
const RELIEF_RETRY_COOLDOWN_MS = 15 * 60_000
const MIN_STOP_AGE_FOR_RELIEF_MS = 60_000

function stopId(kind: ClaudeLimitStoppedAgent['kind'], key: string): string {
  return `${kind}:${key}`
}

// Why: a terminal's hook events that prove the agent got through again; UserPromptSubmit does not,
// the nudge itself raises it.
const TERMINAL_PROGRESS_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'Stop'])

const HOOK_STOP_REASONS: Readonly<Record<string, ClaudeLimitStopReason>> = {
  rate_limit: 'limit',
  authentication_failed: 'auth'
}

export function createClaudeLimitStops(deps: ClaudeLimitStopsDeps) {
  const stops = new Map<string, ClaudeLimitStoppedAgent>()
  const lastReliefResumeAt = new Map<string, number>()
  const resuming = new Set<string>()
  /** Denied stops whose turn has yet to say why it was refused. */
  const unsettled = new Set<string>()

  const publish = (): void => deps.onChanged([...stops.values()])

  const handedOff = async (stop: ClaudeLimitStoppedAgent): Promise<boolean> =>
    (await deps.checkHandoff?.(stop).catch(() => false)) === true

  const record = (stopped: ClaudeLimitStoppedAgent): void => {
    const stop = accounts.withKnownAccount(stopped)
    stops.set(stopId(stop.kind, stop.key), stop)
    // Why: before the stop is published, or the switch would be weighed without the rejection.
    accounts.noteRejection(stop)
    const why = !claudeLimitStopIsAuth(stop)
      ? 'stopped on a usage limit'
      : stop.denied
        ? 'stopped: access refused'
        : 'stopped: sign-in rejected'
    deps.log?.(`${stop.kind} ${stop.key} ${why}`)
    publish()
    // Why: raises the handoff offer now; a limit-cut turn never sends the `done` that would.
    void handedOff(stop)
    accounts.followLate(stop)
  }

  /** A refusal of access turned out to be the end of its sign-in. */
  const settleAsRejected = (stop: ClaudeLimitStoppedAgent): void => {
    delete stop.denied
    accounts.noteRejection(stop)
    deps.log?.(`${stop.kind} ${stop.key} stopped: sign-in rejected`)
    publish()
    accounts.followLate(stop)
  }

  const forget = (id: string): void => {
    unsettled.delete(id)
    if (stops.delete(id)) {
      publish()
    }
  }

  const drop = (from: Map<string, ClaudeLimitStoppedAgent>, id: string): void => {
    if (from === stops) {
      forget(id)
    } else {
      from.delete(id)
    }
  }

  const hold = (stop: ClaudeLimitStoppedAgent): false => {
    deps.log?.(`${stop.kind} ${stop.key} holds unsent text or cannot be read; still stopped`)
    stop.inputHeld = true
    publish()
    return false
  }

  const resume = async (
    stop: ClaudeLimitStoppedAgent,
    from: Map<string, ClaudeLimitStoppedAgent> = stops,
    prompt?: string,
    move?: () => Promise<ClaudeTerminalMove>
  ): Promise<boolean> => {
    const id = stopId(stop.kind, stop.key)
    if (resuming.has(id)) {
      return false
    }
    resuming.add(id)
    try {
      if (await handedOff(stop)) {
        // Why: "continue" would push the old session past its own handoff into auto-compact.
        deps.log?.(`${stop.kind} ${stop.key} handed off before the limit; not nudged`)
        if (from.get(id) === stop) {
          drop(from, id)
        }
        return false
      }
      if (prompt !== undefined && from.get(id) !== stop) {
        // Someone wrote while the handoff was being checked.
        return false
      }
      const moved = await move?.()
      if (moved === 'gone') {
        deps.log?.(`${stop.kind} ${stop.key} was closed; no longer stopped`)
        if (from.get(id) === stop) {
          drop(from, id)
        }
        return false
      }
      if (moved === 'held') {
        return hold(stop)
      }
      if (moved === 'stays') {
        // Why: "continue" on the account that stopped it only stops it again; the next switch retries.
        deps.log?.(`${stop.kind} ${stop.key} is not on the new account yet; still stopped`)
        return false
      }
      if (moved && from.get(id) !== stop) {
        // Its restart already took the prompt.
        return true
      }
      if (moved === 'continued') {
        deps.log?.(`${stop.kind} ${stop.key} continued on the new account`)
        drop(from, id)
        return true
      }
      // Why: a limit or sign-in nudge keeps the plain prompt; only a network nudge names itself.
      const resume = stop.kind === 'terminal' ? deps.resumeTerminal : deps.resumeNativeChat
      const sent = move
        ? await deps.resumeTerminal(stop.key, prompt, () => accounts.mayType(stop))
        : prompt === undefined
          ? await resume(stop.key)
          : await resume(stop.key, prompt)
      if (sent === 'held') {
        return hold(stop)
      }
      deps.log?.(`${stop.kind} ${stop.key} ${sent ? 'nudged to continue' : 'could not be nudged'}`)
      // Why: a pane or session that no longer exists will never need the nudge.
      if (from.get(id) === stop) {
        drop(from, id)
      }
      return sent
    } catch (error) {
      deps.log?.(`${stop.kind} ${stop.key} nudge failed: ${String(error)}`)
      return false
    } finally {
      resuming.delete(id)
    }
  }

  const accounts = createClaudeStopAccounts({
    deps,
    isStillStopped: (stop) => stops.get(stopId(stop.kind, stop.key)) === stop,
    resume: (stop, move) => resume(stop, stops, undefined, move)
  })

  // Custom build (claude-network-continue): agents a network error cut, nudged on a schedule.
  const network = createClaudeNetworkStops({
    now: deps.now,
    enabled: () => deps.networkContinueEnabled?.() !== false,
    scheduleTick: deps.scheduleNetworkTick,
    link: deps.networkLink,
    file: deps.networkStopsFile,
    log: deps.log,
    isResuming: (id) => resuming.has(id),
    resume: (stop, from, prompt) => resume(stop, from, prompt)
  })

  return {
    list(): ClaudeLimitStoppedAgent[] {
      return [...stops.values()]
    },

    onHookStatus(event: ClaudeLimitHookEvent): void {
      if (event.source !== 'claude' || event.isReplay || event.toolAgentId) {
        return
      }
      const id = stopId('terminal', event.paneKey)
      const sessionId =
        event.providerSession?.key === 'session_id' ? event.providerSession.id : null
      if (event.hookEventName === 'SessionEnd') {
        const stop = stops.get(id)
        if (stop) {
          stop.ended = true
          publish()
        }
        network.left(id, null)
      } else if (sessionId) {
        network.left(id, sessionId)
      }
      const reason =
        event.hookEventName === 'StopFailure'
          ? HOOK_STOP_REASONS[event.stopFailureError ?? '']
          : undefined
      if (event.hookEventName === 'StopFailure' && event.stopFailureError === 'server_error') {
        network.record(id, {
          kind: 'terminal',
          key: event.paneKey,
          worktreeId: event.worktreeId ?? null,
          accountId: deps.activeAccountId(),
          stoppedAt: deps.now(),
          resetsAt: null,
          sessionId
        })
        return
      }
      if (reason) {
        const denied =
          reason === 'auth' &&
          claudeSignInVerdict({}, event.payload?.mainAgent?.failure?.message ?? '') === 'stands'
        record({
          kind: 'terminal',
          reason,
          ...(denied && { denied }),
          key: event.paneKey,
          worktreeId: event.worktreeId ?? null,
          accountId: accounts.ofTerminal(event.paneKey),
          stoppedAt: deps.now(),
          resetsAt: null,
          sessionId
        })
        return
      }
      if (event.hookEventName === 'UserPromptSubmit') {
        forget(id)
        network.answered(id)
      }
      if (event.hookEventName === 'Stop') {
        accounts.noteAnswer('terminal', event.paneKey)
      }
      if (TERMINAL_PROGRESS_EVENTS.has(event.hookEventName ?? '')) {
        network.progress(id)
      }
    },

    onNativeFrame(sessionId: string, worktreeId: string | null, frame: ClaudeLimitNativeFrame) {
      const id = stopId('native-chat', sessionId)
      if (isClaudeTransientStopFrame(frame)) {
        if (!network.has(id)) {
          network.record(id, {
            kind: 'native-chat',
            key: sessionId,
            worktreeId,
            accountId: accounts.ofNativeChat(sessionId),
            stoppedAt: deps.now(),
            resetsAt: null,
            sessionId
          })
        }
        return
      }
      const verdict = nativeSignInVerdict(frame, unsettled.has(id))
      const known = stops.get(id)
      if (verdict !== null) {
        unsettled.delete(id)
      }
      if (known?.denied && verdict === 'ended') {
        settleAsRejected(known)
        return
      }
      const reason = nativeStopReason(frame)
      if (reason) {
        if (verdict === 'unsettled' && (!known || known.denied)) {
          unsettled.add(id)
        }
        if (!known) {
          record({
            kind: 'native-chat',
            reason,
            ...(reason === 'auth' && verdict !== 'ended' && { denied: true }),
            key: sessionId,
            worktreeId,
            accountId: accounts.ofNativeChat(sessionId),
            stoppedAt: deps.now(),
            resetsAt: null,
            sessionId,
            subscriptionId: deps.nativeChatSubscription?.(sessionId) ?? null
          })
        }
        return
      }
      if (isClaudeProgressFrame(frame)) {
        accounts.noteAnswer('native-chat', sessionId)
        forget(id)
        network.progress(id)
      } else if (isClaudeSentMessageFrame(frame)) {
        network.answered(id)
      }
    },

    forgetTerminal(paneKey: string): void {
      forget(stopId('terminal', paneKey))
      network.progress(stopId('terminal', paneKey))
    },

    forgetNativeChat(sessionId: string): void {
      forget(stopId('native-chat', sessionId))
      network.progress(stopId('native-chat', sessionId))
    },

    /** Another account became active: every agent stopped on a different account continues. */
    async onAccountChanged(
      activeAccountId: string | null,
      { withoutOwner = false }: { withoutOwner?: boolean } = {}
    ): Promise<void> {
      const onBase = [...stops.values()].filter(
        (stop) =>
          claudeLimitStopOnBaseSignIn(stop) && !(withoutOwner && (stop.denied || stop.ended))
      )
      // Why: a stop records the selection at the stop, but a chat's child keeps the account it spawned on.
      const runsElsewhere = await Promise.all(
        onBase.map(async (stop) =>
          stop.kind === 'native-chat'
            ? ((await deps.nativeChatOnOtherAccount?.(stop.key).catch(() => false)) ?? false)
            : false
        )
      )
      const due = onBase.filter(
        // Why: a sign-in is selected again once it is fixed, so any switch may lift its stops.
        (stop, index) =>
          claudeLimitStopIsAuth(stop) || stop.accountId !== activeAccountId || runsElsewhere[index]
      )
      await accounts.followSwitch(due, activeAccountId)
    },

    /** The owner fixed the sign-in (or says it is fixed): agents stopped on a rejected one continue. */
    async resumeAuthStops(): Promise<{ resumed: number; waiting: number }> {
      const due = [...stops.values()].filter(
        (stop) => claudeLimitStopIsAuth(stop) && claudeLimitStopOnBaseSignIn(stop)
      )
      return accounts.followOrNudge(due)
    },

    /** Custom build (network auto-continue): nudges the network stops now due. */
    onNetworkTick(): Promise<void> {
      return network.tick()
    },

    /** Custom build (network auto-continue): looks whether the link is back for those past the cap. */
    onNetworkProbe(): Promise<void> {
      return network.probe()
    },

    /** The active account has room again (window reset): agents stopped on it continue once. */
    async onActiveUsage(activeAccountId: string | null, limits: ProviderRateLimits): Promise<void> {
      const now = deps.now()
      if (!claudeUsageIsUnderLimit(limits)) {
        return
      }
      const due = [...stops.values()].filter((stop) => {
        const id = stopId(stop.kind, stop.key)
        return (
          stop.accountId === activeAccountId &&
          !claudeLimitStopIsAuth(stop) &&
          claudeLimitStopOnBaseSignIn(stop) &&
          now - stop.stoppedAt >= MIN_STOP_AGE_FOR_RELIEF_MS &&
          now - (lastReliefResumeAt.get(id) ?? 0) >= RELIEF_RETRY_COOLDOWN_MS
        )
      })
      for (const stop of due) {
        lastReliefResumeAt.set(stopId(stop.kind, stop.key), now)
      }
      await Promise.all(due.map((stop) => resume(stop)))
    }
  }
}

export type ClaudeLimitStops = ReturnType<typeof createClaudeLimitStops>
