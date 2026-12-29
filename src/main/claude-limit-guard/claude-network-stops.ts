// Custom build (claude-network-continue): Claude turns the API connection cut — offline, DNS, a dropped
// connection, a sleeping Mac, a 5xx — and when each may be nudged to continue: three timed nudges, then
// for a native chat one more when a probe finds the link back.
import type { ClaudeLimitStoppedAgent } from '../../shared/claude-limit-guard'

type Frame = Record<string, unknown>

// Custom build (network auto-continue, A10 28.11): at most this many nudges in a row per agent; real
// progress (output, a tool call, a finished turn) starts the count over.
export const CLAUDE_NETWORK_CONTINUE_MAX_ATTEMPTS = 3
// Why: the pause before nudge n (1-based), counted from the stop it answers. The CLI has already
// retried for a while before it gives up, so the first waits a minute; the last one covers an outage
// of a quarter of an hour (19.11: 30 minutes, W47 median 15).
const NETWORK_CONTINUE_DELAYS_MS = [60_000, 3 * 60_000, 10 * 60_000] as const
const BUSY_RETRY_MS = 5_000
// Why: one probe serves every waiting agent, and also paces a link that answers while turns keep failing.
const LINK_PROBE_INTERVAL_MS = 90_000
// Why: right after a start panes and chats are still being restored; an earlier nudge finds none.
const RESTORED_MIN_DELAY_MS = 60_000
// Why: work left for longer than a day is the owner's to pick up again, not the app's at launch.
const RESTORED_MAX_AGE_MS = 24 * 60 * 60_000

/** The turn the agent gets: visible in the chat as Orca+'s, and still a plain «go on» to the agent. */
export function claudeNetworkContinuePrompt(attempt: number): string {
  return `Orca+ · связь с API оборвалась посреди хода, продолжаю сам (попытка ${attempt} из ${CLAUDE_NETWORK_CONTINUE_MAX_ATTEMPTS}). Продолжай с того места, где остановился.`
}

/** A native chat's one nudge past the cap, sent once the link is proven back. */
const CLAUDE_NETWORK_LINK_BACK_PROMPT =
  'Orca+ · связь с API вернулась, продолжаю сам. Продолжай с того места, где остановился.'

/** A frame that ends the main agent's turn on a transient API failure: not a limit, not its choice. */
export function isClaudeTransientStopFrame(frame: Frame): boolean {
  if (frame.parent_tool_use_id !== null && frame.parent_tool_use_id !== undefined) {
    return false
  }
  if (frame.type === 'assistant') {
    return frame.error === 'server_error'
  }
  return (
    frame.type === 'result' &&
    frame.is_error === true &&
    typeof frame.api_error_status === 'number' &&
    frame.api_error_status >= 500
  )
}

/** Pause before the next nudge of an agent that has had `sent` nudges in a row; null once used up. */
export function claudeNetworkContinueDelayMs(sent: number): number | null {
  return sent < CLAUDE_NETWORK_CONTINUE_MAX_ATTEMPTS ? NETWORK_CONTINUE_DELAYS_MS[sent] : null
}

/** Stops whose pause is over, with the attempt number each nudge carries. */
export function claudeNetworkStopsDue(
  stops: ReadonlyMap<string, ClaudeLimitStoppedAgent>,
  sentInRow: ReadonlyMap<string, number>,
  now: number
): { id: string; stop: ClaudeLimitStoppedAgent; attempt: number }[] {
  return [...stops.entries()].flatMap(([id, stop]) => {
    const sent = sentInRow.get(id) ?? 0
    const delay = claudeNetworkContinueDelayMs(sent)
    return delay !== null && now - stop.stoppedAt >= delay ? [{ id, stop, attempt: sent + 1 }] : []
  })
}

export type ClaudeNetworkStopsSaved = {
  stops: [id: string, stop: ClaudeLimitStoppedAgent][]
  sentInRow: [id: string, sent: number][]
}

export type ClaudeNetworkStopsFile = {
  load: () => ClaudeNetworkStopsSaved | null
  save: (saved: ClaudeNetworkStopsSaved) => void
}

export type ClaudeNetworkLink = {
  /** True once the API answers over the network. */
  probe: () => Promise<boolean>
  /** Calls `probe` of the stops once after `delayMs`. */
  scheduleProbe: (delayMs: number) => void
}

export type ClaudeNetworkStopsDeps = {
  now: () => number
  /** The owner's switch. */
  enabled: () => boolean
  /** Calls `tick` once after `delayMs`: when the stop just recorded falls due. */
  scheduleTick?: (delayMs: number) => void
  /** Unset: an agent past the cap is left to the owner. */
  link?: ClaudeNetworkLink
  /** Keeps the stops and the counts over an app restart. */
  file?: ClaudeNetworkStopsFile
  log?: (message: string) => void
  /** True while the limit guard is already nudging this agent. */
  isResuming: (id: string) => boolean
  /** Sends `prompt` and drops the stop from `from` once sent (the limit guard's own resume). */
  resume: (
    stop: ClaudeLimitStoppedAgent,
    from: Map<string, ClaudeLimitStoppedAgent>,
    prompt: string
  ) => Promise<unknown>
}

type ClaudeNetworkNudge = { id: string; stop: ClaudeLimitStoppedAgent; attempt: number }

/** Agents cut by the network, waiting for their nudge; kept apart from the limit stops every reader
 *  treats as a limit (cards, account switching). */
export function createClaudeNetworkStops(deps: ClaudeNetworkStopsDeps) {
  const saved = deps.file?.load()
  const stops = new Map<string, ClaudeLimitStoppedAgent>(
    saved?.stops.filter(([, stop]) => deps.now() - stop.stoppedAt < RESTORED_MAX_AGE_MS)
  )
  // Nudges sent in a row per agent, kept across its stops until it gets through again.
  const sentInRow = new Map<string, number>(saved?.sentInRow)
  // Why: a restart mid-send must not find the stop again and send the same nudge twice.
  const sending = new Set<ClaudeLimitStoppedAgent>()
  let probeScheduled = false

  const save = (): void =>
    deps.file?.save({
      stops: [...stops].filter(([, stop]) => !sending.has(stop)),
      sentInRow: [...sentInRow]
    })

  // Why: only a chat — typing into a terminal after an open-ended wait can land in the owner's own turn.
  const waitsForLink = (id: string, stop: ClaudeLimitStoppedAgent): boolean =>
    stop.kind === 'native-chat' && (sentInRow.get(id) ?? 0) === CLAUDE_NETWORK_CONTINUE_MAX_ATTEMPTS

  const requestProbe = (): void => {
    if (!probeScheduled && deps.link) {
      probeScheduled = true
      deps.link.scheduleProbe(LINK_PROBE_INTERVAL_MS)
    }
  }

  const clear = (): void => {
    if (stops.size > 0) {
      stops.clear()
      save()
    }
  }

  const send = async (
    due: ClaudeNetworkNudge[],
    prompt: (attempt: number) => string
  ): Promise<void> => {
    if (due.length === 0) {
      return
    }
    // Why: picked and counted before any await, so a second tick cannot send the same attempt.
    for (const { id, stop, attempt } of due) {
      sentInRow.set(id, attempt)
      sending.add(stop)
    }
    save()
    await Promise.all(
      due.map(async ({ id, stop, attempt }) => {
        await deps.resume(stop, stops, prompt(attempt))
        sending.delete(stop)
        // Why: a nudge that threw leaves its stop behind with no timer, and a waiting stop would
        // hide the chat's next cut; the attempt is spent, the next cut records afresh.
        if (stops.get(id) === stop) {
          stops.delete(id)
        }
      })
    )
  }

  for (const [id, stop] of stops) {
    const delay = claudeNetworkContinueDelayMs(sentInRow.get(id) ?? 0)
    if (delay === null && !waitsForLink(id, stop)) {
      stops.delete(id)
    } else if (delay === null) {
      deps.log?.(`${stop.kind} ${stop.key} still waiting for the link after a restart`)
      requestProbe()
    } else {
      deps.scheduleTick?.(Math.max(RESTORED_MIN_DELAY_MS, stop.stoppedAt + delay - deps.now()))
    }
  }

  return {
    has: (id: string): boolean => stops.has(id),

    record(id: string, stop: ClaudeLimitStoppedAgent): void {
      const what = `${stop.kind} ${stop.key} stopped on a network error`
      if (!deps.enabled()) {
        deps.log?.(`${what}; auto-continue is off`)
        return
      }
      const sent = sentInRow.get(id) ?? 0
      const delay = claudeNetworkContinueDelayMs(sent)
      if (delay === null && !(deps.link && waitsForLink(id, stop))) {
        // Why: the cap — a link that keeps failing waits for the owner instead of looping.
        deps.log?.(`${what} again; ${sent} nudges used, left to the owner`)
        return
      }
      stops.set(id, stop)
      save()
      if (delay === null) {
        requestProbe()
        deps.log?.(`${what} again; ${sent} nudges used, waiting for the link`)
        return
      }
      deps.scheduleTick?.(delay)
      deps.log?.(`${what}; nudge ${sent + 1} in ${Math.round(delay / 1000)}s`)
    },

    /** Someone wrote to the agent (the owner, or the nudge itself): this stop is answered. */
    answered(id: string): void {
      if (stops.delete(id)) {
        save()
      }
    },

    /** The agent's program ended, or its pane went on to another conversation. */
    left(id: string, sessionId: string | null): void {
      const cut = stops.get(id)?.sessionId
      if (sessionId === null || (cut && cut !== sessionId)) {
        this.progress(id)
      }
    },

    /** The agent got through again: its next network stop starts a fresh count. */
    progress(id: string): void {
      const hadStop = stops.delete(id)
      if (sentInRow.delete(id) || hadStop) {
        save()
      }
    },

    async tick(): Promise<void> {
      if (!deps.enabled()) {
        clear()
        return
      }
      const ready = claudeNetworkStopsDue(stops, sentInRow, deps.now())
      const due = ready.filter(({ id }) => !deps.isResuming(id))
      if (due.length < ready.length) {
        // Why: the guard is nudging that agent already; look again shortly, no timer is left for it.
        deps.scheduleTick?.(BUSY_RETRY_MS)
      }
      await send(due, claudeNetworkContinuePrompt)
    },

    /** One look at the link for every chat past the cap: back → each gets its last nudge. */
    async probe(): Promise<void> {
      if (!probeScheduled) {
        return
      }
      probeScheduled = false
      if (!deps.enabled()) {
        clear()
        return
      }
      const waiting = [...stops].filter(([id, stop]) => waitsForLink(id, stop))
      if (waiting.length === 0) {
        return
      }
      const up = (await deps.link?.probe().catch(() => false)) === true
      if (!deps.enabled()) {
        clear()
        return
      }
      const still = waiting.filter(([id, stop]) => stops.get(id) === stop)
      const due = up ? still.filter(([id]) => !deps.isResuming(id)) : []
      if (due.length < still.length) {
        requestProbe()
      }
      await send(
        due.map(([id, stop]) => ({ id, stop, attempt: CLAUDE_NETWORK_CONTINUE_MAX_ATTEMPTS + 1 })),
        () => CLAUDE_NETWORK_LINK_BACK_PROMPT
      )
    }
  }
}
