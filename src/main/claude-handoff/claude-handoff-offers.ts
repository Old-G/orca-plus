// Custom build (claude-handoff-launch): turns a finished Claude turn that left a fresh handoff file
// into an offer the user can accept. It reads hook status only; it never derives agent status.
import type { EnrichedAgentHookEventPayload } from '../agent-hooks/server/rows/status-row-types'
import {
  claudeHandoffRelativePath,
  parseClaudeHandoffFile,
  type ClaudeHandoffFile,
  type ClaudeHandoffOffer
} from '../../shared/claude-handoff-file'
import { parsePaneKey } from '../../shared/workspace-layout/stable-pane-id'

export type ClaudeHandoffOfferDeps = {
  /** Null when the file is absent or the execution host cannot be read; never guessed. */
  readWorktreeFile: (worktreeId: string, relativePath: string) => Promise<string | null>
  /**
   * Custom build (T19): the session's handoffs in its chat's own Claude folder, each with the workspace
   * it names. Only files of this chat's repo; none on another host. `transcriptPath` tells a terminal
   * chat's folder, which no session record names.
   */
  readProfileHandoffs?: (
    worktreeId: string,
    sessionId: string,
    tabId: string | undefined,
    transcriptPath: string | undefined
  ) => Promise<readonly { content: string; worktreeId: string }[]>
  describeWorktree: (worktreeId: string) => string
  onOffersChanged: (offers: ClaudeHandoffOffer[]) => void
  now?: () => number
  /** Whether Strata's context gate fired for the session; null when this host cannot tell. */
  contextGateFired?: (worktreeId: string, sessionId: string) => Promise<boolean | null>
  /** Handoffs the user already launched or dismissed; outlives a restart. */
  handled?: ClaudeHandoffHandledStore
  /**
   * Custom build (claude-handoff-launch): the other workspaces of the same project. A chat that moved
   * into a worktree mid-session writes its handoff there, not where it started (28.10).
   */
  siblingWorktrees?: (worktreeId: string) => string[]
  /**
   * Custom build (claude-handoff-model, owner 14.11): whether the chat already started its successor
   * itself (`orca agent launch` after writing the handoff). Then no offer: a second successor on the
   * same handoff is a duplicate (14.11: one started by the chat, one by «New session» seconds later).
   * `tabId` is the chat's tab — Orca's chat id, which the launch links by, is in it; the file is named
   * by Claude's session id. False when this host cannot tell.
   */
  successorStarted?: (handoff: {
    worktreeId: string
    sessionId: string
    tabId: string | undefined
    created: string
  }) => Promise<boolean>
}

export type ClaudeHandoffHandledStore = {
  has: (key: string) => boolean
  add: (key: string) => void
}

export type ClaudeHandoffOffers = {
  onStatus: (event: EnrichedAgentHookEventPayload) => Promise<void>
  list: () => ClaudeHandoffOffer[]
  /** The offer with its file as it is now; null when either is gone. The offer stays listed. */
  resolve: (id: string) => Promise<{ offer: ClaudeHandoffOffer; file: ClaudeHandoffFile } | null>
  dismiss: (id: string) => void
  /** Custom build (hq-handoff-once): the auto-start did not start it; the offer now shows, with why. */
  markNotStarted: (id: string, why: string) => void
  /** Custom build (T19): its chat opened without a confirmed prompt; the card says so, no start repeats. */
  markOpened: (offer: ClaudeHandoffOffer, why: string) => void
  /** Custom build (T19): the sweep's look at a chat whose turn is over, should its `done` have been missed. */
  recheck: (worktreeId: string, sessionId: string, tabId: string) => Promise<void>
  /**
   * Whether the session wrote its handoff in the turn that stopped at `stoppedAt` — a turn cut off
   * by a usage limit ends without the `done` this module otherwise listens for. Raises the offer
   * if the user has not had it yet; `tabId` is the stopped chat's, so HQ+ places the offer on it.
   */
  checkStoppedSession: (
    worktreeId: string,
    sessionId: string,
    stoppedAt: number,
    tabId?: string
  ) => Promise<boolean>
}

// Why: the file is written in the very turn that stops, so an older one is a leftover.
const FRESH_FOR_MS = 30 * 60_000
const SEEN_LIMIT = 200
const HANDOFF_WRITE_CHECKS_MS = [1_500, 5_000, 15_000]
const HANDOFF_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])

/** A Write/Edit of this session's handoff; the status carries a path cut to 160 chars or its tail. */
function writesHandoff(
  toolName: string | undefined,
  toolInput: string | undefined,
  sessionId: string
): boolean {
  if (!toolName || !HANDOFF_WRITE_TOOLS.has(toolName) || !toolInput) {
    return false
  }
  return toolInput.endsWith(`handoff-${sessionId}.md`) || /[\\/]handoff[\\/]/.test(toolInput)
}

export function createClaudeHandoffOffers(deps: ClaudeHandoffOfferDeps): ClaudeHandoffOffers {
  const now = deps.now ?? Date.now
  const offers = new Map<string, ClaudeHandoffOffer>()
  // Why: one handoff must be offered once, even though every later Stop of that session sees it.
  const seen = new Set<string>()
  const reading = new Set<string>()
  const transcripts = new Map<string, string>()
  // Why: an opened, unconfirmed chat leaves no journal link, so a rewritten file would start a second one.
  const openedAt = new Map<string, number>()

  const publish = (): void => deps.onOffersChanged([...offers.values()])
  const remember = (key: string): void => {
    seen.add(key)
    if (seen.size > SEEN_LIMIT) {
      seen.delete(seen.values().next().value ?? key)
    }
  }
  const readIn = async (
    worktreeId: string,
    sessionId: string
  ): Promise<ClaudeHandoffFile | null> => {
    const relativePath = claudeHandoffRelativePath(sessionId)
    if (!relativePath) {
      return null
    }
    const content = await deps.readWorktreeFile(worktreeId, relativePath).catch(() => null)
    return content === null ? null : parseClaudeHandoffFile(content, sessionId)
  }
  type Found = { file: ClaudeHandoffFile; worktreeId: string }
  const readInProfile = async (
    worktreeId: string,
    sessionId: string,
    tabId: string | undefined
  ): Promise<Found[]> => {
    const read =
      (await deps
        .readProfileHandoffs?.(worktreeId, sessionId, tabId, transcripts.get(sessionId))
        .catch(() => [])) ?? []
    return read.flatMap((entry) => {
      const file = parseClaudeHandoffFile(entry.content, sessionId)
      return file ? [{ file, worktreeId: entry.worktreeId }] : []
    })
  }
  /**
   * The session's handoff and the workspace it is for: the newer of its own workspace's and its Claude
   * folder's (a chat may have left an older one in the other place), then the project's other workspaces.
   */
  const find = async (
    worktreeId: string,
    sessionId: string,
    tabId: string | undefined
  ): Promise<Found | null> => {
    const own = await readIn(worktreeId, sessionId)
    const near = [
      ...(own ? [{ file: own, worktreeId }] : []),
      ...(await readInProfile(worktreeId, sessionId, tabId))
    ]
    if (near.length > 0) {
      return near.reduce((best, next) =>
        Date.parse(next.file.created) > Date.parse(best.file.created) ? next : best
      )
    }
    for (const candidate of deps.siblingWorktrees?.(worktreeId) ?? []) {
      const file = await readIn(candidate, sessionId)
      if (file) {
        return { file, worktreeId: candidate }
      }
    }
    return null
  }
  const offerKey = (sessionId: string, created: string): string => `${sessionId}\n${created}`
  // Why: a handoff written for another reason (e.g. before a restart) must not offer a new session.
  const contextFilled = async (worktreeId: string, sessionId: string): Promise<boolean> =>
    (await deps.contextGateFired?.(worktreeId, sessionId)) !== false

  const startedItsOwn = async (
    worktreeId: string,
    sessionId: string,
    file: ClaudeHandoffFile,
    tabId: string | undefined
  ): Promise<boolean> =>
    (await deps
      .successorStarted?.({ worktreeId, sessionId, tabId, created: file.created })
      .catch(() => false)) === true

  const raise = async (
    worktreeId: string,
    sessionId: string,
    file: ClaudeHandoffFile,
    tabId?: string,
    tabWorktreeId?: string
  ): Promise<void> => {
    const key = offerKey(sessionId, file.created)
    if (now() - (openedAt.get(sessionId) ?? -Infinity) < FRESH_FOR_MS) {
      return
    }
    if (
      seen.has(key) ||
      deps.handled?.has(key) ||
      (await startedItsOwn(worktreeId, sessionId, file, tabId))
    ) {
      return
    }
    remember(key)
    offers.set(sessionId, {
      id: sessionId,
      worktreeId,
      worktreeTitle: deps.describeWorktree(worktreeId),
      sessionId,
      created: file.created,
      branch: file.branch,
      head: file.head,
      pushed: file.pushed,
      raisedAt: now(),
      ...(tabId ? { tabId } : {}),
      ...(tabWorktreeId && tabWorktreeId !== worktreeId ? { tabWorktreeId } : {})
    })
    publish()
  }

  /** The `done` path: the session's fresh handoff, written with its context full, becomes an offer. */
  const check = async (
    worktreeIdOfEvent: string,
    sessionId: string,
    tabId: string | undefined
  ): Promise<void> => {
    if (reading.has(sessionId)) {
      return
    }
    reading.add(sessionId)
    try {
      const found = await find(worktreeIdOfEvent, sessionId, tabId)
      if (!found) {
        return
      }
      // Why: the new session starts where the handoff was written.
      const { file, worktreeId } = found
      // Why no lower bound: the agent writes `created` from a guess, often later than the real
      // time (27.10: 22:58 on a file written at 22:01); the file is this session's, so it is fresh.
      const age = now() - Date.parse(file.created)
      if (age > FRESH_FOR_MS) {
        return
      }
      if (await contextFilled(worktreeId, sessionId)) {
        await raise(worktreeId, sessionId, file, tabId, worktreeIdOfEvent)
      }
    } finally {
      reading.delete(sessionId)
    }
  }

  // Why (hq-handoff-auto, owner 24.11): the chat starts its own successor 2–30 s after it writes the
  // file, so waiting for its `done` lost every start to it. The status comes as the tool begins, so
  // the file may not be there yet: look a few times.
  const writeTimers = new Map<string, ReturnType<typeof setTimeout>[]>()
  const watchWrite = (worktreeId: string, sessionId: string, tabId: string | undefined): void => {
    for (const timer of writeTimers.get(sessionId) ?? []) {
      clearTimeout(timer)
    }
    const timers = HANDOFF_WRITE_CHECKS_MS.map((delay, index) =>
      setTimeout(() => {
        if (index === HANDOFF_WRITE_CHECKS_MS.length - 1) {
          writeTimers.delete(sessionId)
        }
        void check(worktreeId, sessionId, tabId)
      }, delay)
    )
    for (const timer of timers) {
      ;(timer as { unref?: () => void }).unref?.()
    }
    writeTimers.set(sessionId, timers)
  }

  return {
    onStatus: async (event) => {
      const sessionId =
        event.providerSession?.key === 'session_id' ? event.providerSession.id : null
      if (
        event.payload.agentType !== 'claude' ||
        event.isReplay ||
        event.restoredUnconfirmed ||
        !event.worktreeId ||
        !sessionId
      ) {
        return
      }
      if (event.providerSession?.transcriptPath) {
        transcripts.set(sessionId, event.providerSession.transcriptPath)
      }
      const tabId = event.tabId ?? parsePaneKey(event.paneKey)?.tabId
      if (writesHandoff(event.payload.toolName, event.payload.toolInput, sessionId)) {
        watchWrite(event.worktreeId, sessionId, tabId)
      }
      // Why: a background command or subagent keeps the row `working` after the turn has ended.
      if ((event.payload.mainAgent?.state ?? event.payload.state) !== 'done') {
        return
      }
      await check(event.worktreeId, sessionId, tabId)
    },
    list: () => [...offers.values()],
    resolve: async (id) => {
      const offer = offers.get(id)
      if (!offer) {
        return null
      }
      const found = await find(offer.worktreeId, offer.sessionId, offer.tabId)
      return found ? { offer, file: found.file } : null
    },
    dismiss: (id) => {
      const offer = offers.get(id)
      if (offer) {
        deps.handled?.add(offerKey(offer.sessionId, offer.created))
      }
      if (offers.delete(id)) {
        publish()
      }
    },
    markNotStarted: (id, why) => {
      const offer = offers.get(id)
      if (offer && offer.autoStartError !== why) {
        offers.set(id, { ...offer, autoStartError: why })
        publish()
      }
    },
    markOpened: (offer, why) => {
      openedAt.set(offer.sessionId, now())
      offers.set(offer.id, { ...offer, autoStartError: why, opened: true })
      publish()
    },
    recheck: check,
    checkStoppedSession: async (stoppedIn, sessionId, stoppedAt, tabId) => {
      const found = await find(stoppedIn, sessionId, tabId)
      if (!found) {
        return false
      }
      const { file, worktreeId } = found
      // Why: measured against the stop, not now — the limit may lift hours after the handoff.
      const beforeStop = stoppedAt - Date.parse(file.created)
      if (beforeStop > FRESH_FOR_MS) {
        return false
      }
      // Why: with room left in the context the stopped session itself should resume.
      if (!(await contextFilled(worktreeId, sessionId))) {
        return false
      }
      await raise(worktreeId, sessionId, file, tabId, stoppedIn)
      return true
    }
  }
}
