// Custom build (hq-plus-sessions): HQ+'s session dispatcher. `orca hq dispatch` hands work to a
// thread — its chat continues it, a new chat takes it over, or it waits in the queue; a timer drains
// the queue and starts handoffs nobody took up; a chat closes only once its turn is in the journal.
// Off does nothing, report mode only writes what it would do, on acts.
import { HQ_JOURNAL_KIND, isHqThreadAddress } from '../../shared/hq-journal'
import type {
  HqDispatchDecision,
  HqDispatchResult,
  HqLiveSession,
  HqMayCloseResult,
  HqSessionsResult
} from '../../shared/hq-sessions'
import type { HqCaller } from '../hq-journal/hq-journal-rooms'
import { carryOutHqDispatch, HqChatOpeningError } from './hq-session-act'
import { decideHqDispatch } from './hq-session-decide'
import { decideHqColdChat } from './hq-cold-chat'
import { resolveHqPinTarget, type HqChatPinResult } from './hq-chat-pin'
import { closeFinishedHqChats } from './hq-cleanup-actions'
import { hqMayClose } from './hq-session-close'
import {
  createHqSessionJournal,
  describeHqDispatch,
  hqWorkKey,
  type HqSessionsDeps
} from './hq-session-journal'
import { sweepHqSessions } from './hq-session-sweep'
import { createHqShortCache } from './hq-sessions-short-cache'
import { closeTakenOver } from './hq-undelivered'

export type { HqHandoffOfferRef, HqSessionsDeps } from './hq-session-journal'

const OFF = 'The session dispatcher is off (Settings → Workspace → «Session dispatcher»).'

export type HqDispatchRequest = { address: string; prompt: string; dryRun?: boolean }

export type HqSessionsService = {
  dispatch: (caller: HqCaller, request: HqDispatchRequest) => Promise<HqDispatchResult>
  /** The chats and what the dispatcher would do, from a short cache; `run` reads them anew and carries it out (mode on). */
  sweep: (options?: { run?: boolean }) => Promise<HqSessionsResult>
  /** Custom build (hq-autoclose-seconds, T2 22.12): closes those of these chats that finished, without waiting
   *  for the sweep; returns the ones only something passing keeps open, to be looked at again. */
  closeFinished: (sessionIds: ReadonlySet<string>, retry?: boolean) => Promise<ReadonlySet<string>>
  /** Custom build (hq-close-keeps-messages, T2c 22.12): `close`s a chat `to` took over once what waits in its
   *  queue is in `to`'s; false, and it stays open, when something could not go. */
  closeTakenOver: (from: string, to: string, close: () => Promise<boolean>) => Promise<boolean>
  mayClose: (sessionId: string, reason: 'cleanup' | 'handoff') => Promise<HqMayCloseResult>
  /**
   * Custom build (hq-cold-handoff, L3): with the switch on, a message for a cold chat (quiet over an hour,
   * 100k+ tokens) starts a new chat on its thread from its report, which takes `work`; its session id, or
   * null — then the message goes to the old chat as before.
   */
  coldHandoff: (request: {
    sessionId: string
    work: string
    from: string | null
  }) => Promise<string | null>
  /**
   * Custom build (pulse-wake, C2): a closed chat that asked to be woken by an answer (`--wake`) gets a new
   * chat on its thread, seeded from it, taking `work`; its session id, or null (dispatcher off, no
   * address, the chat did not start).
   */
  wakeFrom: (request: {
    sessionId: string
    work: string
    deliver: HqSessionsDeps['deliver']
  }) => Promise<string | null>
  /** Custom build (hq-lead-reassign): the chats now, nothing carried out. */
  live: () => Promise<HqLiveSession[]>
  /** Custom build (hq-chat-pin): pin or unpin the chat `target` names (id, 8-char prefix or thread address). */
  pin: (target: string, pinned: boolean, exact?: boolean) => Promise<HqChatPinResult>
}

export function createHqSessions(deps: HqSessionsDeps): HqSessionsService {
  const journal = createHqSessionJournal(deps)
  let sweeping: Promise<HqSessionsResult> | null = null
  let sweepingMode = ''
  // Custom build (hq-sessions-short-cache, T4b): dropped after what may change a chat, not on every message.
  const listed = createHqShortCache<HqSessionsResult>(deps.now)
  // Why after, failed or not: a list read while the chats were changing is not kept either.
  const carryOut: typeof carryOutHqDispatch = (...args) =>
    carryOutHqDispatch(...args).finally(listed.drop)
  // Why one at a time (T2 22.12): the sweep and a finished chat's own close must not close it, or pass its
  // undelivered messages on, twice.
  let acting: Promise<unknown> = Promise.resolve()
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const next = acting.then(work)
    acting = next.catch(() => undefined)
    return next
  }

  return {
    live: () => deps.live(),

    async pin(target, pinned, exact = false) {
      const chat = resolveHqPinTarget(await deps.live(), target, pinned && !exact)
      if (!deps.pinChat) {
        throw new Error('Pinning is not available on this host.')
      }
      deps.pinChat(chat.sessionId, pinned)
      listed.drop()
      return { sessionId: chat.sessionId, address: chat.address, pinned }
    },

    async dispatch(caller, request) {
      const address = request.address.trim()
      if (!isHqThreadAddress(address)) {
        throw new Error(`Not a thread address (<project>/<task>): ${request.address}`)
      }
      if (!request.prompt.trim()) {
        throw new Error('Say what the work is: --prompt <text>.')
      }
      // Custom build (chat-send-anywhere): a chat of any room hands work to any room's thread.
      const project = address.split('/')[0] ?? ''
      const mode = deps.mode()
      const dryRun = request.dryRun === true
      const decision = decideHqDispatch({
        project,
        address,
        sessions: await deps.live([address]),
        now: deps.now()
      })
      const result = (
        acted: boolean,
        done: { decision: HqDispatchDecision; sessionId: string | null; entryId: string | null },
        note: string | null
      ): HqDispatchResult => ({
        mode,
        dryRun,
        acted,
        decision: done.decision,
        sessionId: done.sessionId,
        entryId: done.entryId,
        note
      })
      const nothing = { decision, sessionId: null, entryId: null }
      if (dryRun) {
        return result(false, nothing, null)
      }
      if (mode === 'off' || !deps.enabled()) {
        return result(false, nothing, OFF)
      }
      if (mode === 'report') {
        const entryId = await journal.plan(
          describeHqDispatch(decision),
          project,
          address,
          `${HQ_JOURNAL_KIND.sessionPlan}:dispatch:${address}:${hqWorkKey(request.prompt)}`
        )
        listed.drop()
        return result(
          false,
          { ...nothing, entryId },
          'Report mode: written to the journal, nothing done. Hand it over yourself (`orca chat send`) or switch the dispatcher on.'
        )
      }
      try {
        return result(true, await carryOut(deps, journal, caller, decision, request.prompt), null)
      } catch (error) {
        // Custom build (hq-handoff-once): a second piece of work while the thread's new chat opens
        // waits in the queue; the sweep hands it to that chat instead of dropping it.
        if (!(error instanceof HqChatOpeningError)) {
          throw error
        }
        const queued: HqDispatchDecision = {
          kind: 'queue',
          address: decision.address,
          why: error.why
        }
        return result(true, await carryOut(deps, journal, caller, queued, request.prompt), null)
      }
    },

    sweep(options = {}) {
      const run = options.run === true
      const cleanup = deps.cleanupMode?.() ?? 'off'
      if (!run) {
        // Why the settings: `orca hq sessions --cleanup on` switches one and lists right after.
        const settings = `${deps.mode()}:${deps.enabled()}:${deps.autoHandoff()}:${cleanup}`
        return listed.read(settings, () => sweepHqSessions(deps, journal, false, cleanup))
      }
      // Why: the timer and a manual run must not start one handoff twice.
      // Why the mode (Codex 07.12, r2): a sweep that began under another cleanup mode (`orca hq sessions
      // --cleanup on --run` right after a timer sweep in report) is waited out, then one runs under this one.
      // Why passed in (r2): the sweep decides under the very mode it was deduplicated by.
      const mode = `${deps.enabled()}:${cleanup}`
      if (sweeping && sweepingMode === mode) {
        return sweeping
      }
      const next: Promise<HqSessionsResult> = alone(() =>
        sweepHqSessions(deps, journal, true, cleanup)
      ).finally(() => {
        if (sweeping === next) {
          sweeping = null
        }
        listed.drop()
      })
      sweeping = next
      sweepingMode = mode
      return next
    },

    closeFinished: (sessionIds, retry = false) =>
      alone(() => closeFinishedHqChats(deps, journal, sessionIds, retry)).finally(listed.drop),

    // Why not one at a time: a sweep waits for the handoff it starts, and that handoff closes the old chat.
    closeTakenOver: (from, to, close) =>
      closeTakenOver(deps, journal, from, to, close).finally(listed.drop),

    async mayClose(sessionId, reason) {
      const checked = await hqMayClose(deps, journal, sessionId, reason)
      if (checked.ok) {
        listed.drop()
      }
      return checked
    },

    async wakeFrom(request) {
      if (!deps.enabled()) {
        return null
      }
      try {
        const session = (await deps.live()).find(
          (candidate) => candidate.sessionId === request.sessionId
        )
        if (!session?.address) {
          return null
        }
        const done = await carryOut(
          { ...deps, deliver: request.deliver },
          journal,
          deps.dispatcherCaller(),
          {
            kind: 'new',
            address: session.address,
            project: session.address.split('/')[0] ?? '',
            seedFrom: session.sessionId,
            why: 'an answer came to a chat that closed to wait for it (--wake)'
          },
          request.work
        )
        return done.sessionId
      } catch (error) {
        deps.log(
          `wake handoff of ${request.sessionId} failed: ${error instanceof Error ? error.message : String(error)}`
        )
        return null
      }
    },

    async coldHandoff(request) {
      if (deps.coldChatHandoff?.() !== true || !deps.enabled()) {
        return null
      }
      try {
        const session = (await deps.live()).find(
          (candidate) => candidate.sessionId === request.sessionId
        )
        const tokens = session ? ((await deps.contextTokens?.(session.sessionId)) ?? null) : null
        const verdict = decideHqColdChat({ session, tokens, from: request.from, now: deps.now() })
        if (!verdict.cold || !session?.address) {
          return null
        }
        const done = await carryOut(
          deps,
          journal,
          deps.dispatcherCaller(),
          {
            kind: 'new',
            address: session.address,
            project: session.address.split('/')[0] ?? '',
            seedFrom: session.sessionId,
            why: `a message came to a cold chat: ${verdict.why}`
          },
          request.work
        )
        return done.sessionId
      } catch (error) {
        // Why: a new chat that did not start must not lose the message; it goes to the old chat.
        deps.log(
          `cold handoff of ${request.sessionId} failed, delivering as before: ${error instanceof Error ? error.message : String(error)}`
        )
        return null
      }
    }
  }
}

let provided: HqSessionsService | null = null

export function provideHqSessions(service: HqSessionsService | null): void {
  provided = service
}

export function getHqSessions(): HqSessionsService | null {
  return provided
}
