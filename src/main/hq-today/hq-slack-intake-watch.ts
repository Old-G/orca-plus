// Custom build (hq-slack-intake): runs the 👾 watch — a full pass every half minute, and (router v2
// T7) a quick pass the moment Slack pushes the owner's own 👾 or 🆕 down the Socket Mode connection.
// The half-minute pass stays as the insurance for a dropped socket and for removed marks.
// The Claude background pause holds only the background part (owner 09.12): a 👾 is the owner's own
// ask and the router picks its chat with Jev, so his marks reach the board in a pause too — the pause
// had kept them off it for hours. Local DM and mention cards need no model either.
import type { HqReaderHealth } from './hq-reader-outage'
import { hqReaderInterval } from './hq-reader-interval'
import { HQ_INTAKE_EMOJI, hqIntakeKey, hqRouterNewMarkName } from '../../shared/hq-slack-intake'
import { claudeBackgroundAllows } from '../claude-limit-guard/claude-background-gate'
import { createDebouncedSingleFlight } from '../orca-plus/debounced-single-flight'
import { onSlackReactionPush, type SlackReactionPush } from '../slack/slack-reaction-push'
import { getSlackReaderMetadata } from '../slack/slack-reader-token-store'
import { pollHqSlackIntake, type HqSlackIntakeDeps } from './hq-slack-intake'
import type { HqMarkSightings } from './hq-intake-answers'

// Why: no model is involved, and Slack allows about 20 reads a minute of each kind; 30 s uses two.
export const HQ_SLACK_INTAKE_POLL_MS = 30_000
const FIRST_POLL_MS = 25_000
// Why: reactions.list may not show a mark the instant Slack pushes it; one more quick look covers it.
const PUSH_RETRY_MS = 2_000

export type HqSlackIntakeRouter = Partial<HqSlackIntakeDeps>

export type HqIntakePushDeps = {
  /** The owner's Slack user id (the reader token's), null while none is saved. */
  owner: () => string | null
  /** The mark emoji names now in force; null for a mark that is off. */
  marks: () => readonly (string | null)[]
  kick: () => void
  /** One log line per pushed mark: how long after the reaction it reached Orca+. */
  note?: (push: SlackReactionPush, lagMs: number | null) => void
  now: () => number
}

/** Everyone's reactions in the owner's channels come down the socket; only his own marks wake the watch. */
export function hqIntakePushKick(deps: HqIntakePushDeps): (push: SlackReactionPush) => void {
  return (push) => {
    const owner = deps.owner()
    if (!owner || push.user !== owner || !deps.marks().includes(push.reaction)) {
      return
    }
    deps.note?.(push, push.at === null ? null : Math.max(0, deps.now() - push.at))
    deps.kick()
  }
}

/** The owner's pushed marks for this Orca+, with a line in the router's mark log for each. */
export function hqIntakeOwnerPushes(
  /** Only the router fields the marks read. */
  store: { getSettings: () => Parameters<typeof hqRouterNewMarkName>[0] },
  noteMark: ((key: string, outcome: string) => void) | undefined,
  /** Fix 05.12 (Codex P1): the push's reaction time, for a 👾 on an already passed answer. */
  sightings?: HqMarkSightings
): (kick: () => void) => () => void {
  return (kick) =>
    onSlackReactionPush(
      hqIntakePushKick({
        owner: () => getSlackReaderMetadata()?.user.id ?? null,
        marks: () => [HQ_INTAKE_EMOJI, hqRouterNewMarkName(store.getSettings())],
        kick,
        note: (push, lagMs) => {
          // Why (Codex P2 05.12): a pushed 🆕 is not the 👾's time.
          if (push.reaction === HQ_INTAKE_EMOJI) {
            sightings?.pushed(hqIntakeKey(push), push.at)
          }
          noteMark?.(
            hqIntakeKey(push),
            lagMs === null ? 'pushed' : `pushed ${lagMs} ms after the mark`
          )
        },
        now: Date.now
      })
    )
}

export function startHqSlackIntake(
  deps: HqSlackIntakeDeps & {
    /** The router's part, asked on each pass: it may be switched on meanwhile. */
    router?: () => HqSlackIntakeRouter
    health?: HqReaderHealth
    /** What a pass that ended could not read; asking clears it. */
    takeMissed?: () => unknown
    /** Router v2 T7: calls `kick` when Slack pushes one of the owner's marks; returns the unsubscribe. */
    pushes?: (kick: () => void) => () => void
  }
): () => void {
  // Why (router v2 T7): a quick pass only after a full one that read, so the first look of a run —
  // which records the marks made before the trial — always sees every mark; and a half-minute tick
  // is never swallowed by a push that lands at the same time.
  let fullDone = false
  let fullWanted = false
  let quickNext = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  let nextDm = Infinity
  let stopped = false
  const wakeDmAt = (at: number): void => {
    if (stopped || nextDm <= at) {
      return
    }
    clearTimeout(deadline)
    nextDm = at
    deadline = setTimeout(
      () => {
        nextDm = Infinity
        fullWanted = true
        void flight.runNow()
      },
      Math.max(0, at - deps.now())
    )
    deadline.unref?.()
  }
  const flight = createDebouncedSingleFlight(
    async () => {
      const quick = quickNext && fullDone && !fullWanted
      quickNext = false
      if (!quick) {
        fullWanted = false
        clearTimeout(deadline)
        nextDm = Infinity
      }
      const read = await pollHqSlackIntake(
        { ...deps, ...deps.router?.(), wakeDmAt },
        {
          quick,
          background: claudeBackgroundAllows('Slack mentions and card routes')
        }
      )
      const missed = deps.takeMissed?.()
      if (missed) {
        deps.health?.failed(missed)
      } else if (!quick && read >= 0) {
        // Why only a full pass: a quick one reads the marks alone and says nothing of the mentions.
        deps.health?.passed()
      }
      if (!quick) {
        fullDone ||= read >= 0
      }
    },
    (error) => {
      deps.takeMissed?.()
      if (deps.health && !stopped) {
        deps.health.failed(error)
      } else {
        console.warn('[hq-slack-intake] poll failed:', error)
      }
    },
    FIRST_POLL_MS
  )
  const stopInterval = hqReaderInterval(() => {
    fullWanted = true
    void flight.runNow()
  }, HQ_SLACK_INTAKE_POLL_MS)
  flight.schedule()
  const retries = new Set<ReturnType<typeof setTimeout>>()
  const quickPass = (): void => {
    quickNext = true
    void flight.runNow()
  }
  const unsubscribe = deps.pushes?.(() => {
    quickPass()
    const retry = setTimeout(() => {
      retries.delete(retry)
      quickPass()
    }, PUSH_RETRY_MS)
    retry.unref?.()
    retries.add(retry)
  })
  return () => {
    stopped = true
    clearTimeout(deadline)
    stopInterval()
    flight.dispose()
    unsubscribe?.()
    for (const retry of retries) {
      clearTimeout(retry)
    }
  }
}
