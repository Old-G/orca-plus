// Custom build (claude-limit-guard): which account a stopped agent runs on, and how it follows a switch.
import {
  claudeLimitStopIsAuth,
  claudeLimitStopOnBaseSignIn,
  type ClaudeLimitStoppedAgent
} from '../../shared/claude-limit-guard'
import type { ClaudeLimitStopsDeps, ClaudeTerminalMove } from './claude-limit-stops-deps'

type Move = () => Promise<ClaudeTerminalMove>

export function createClaudeStopAccounts(options: {
  deps: ClaudeLimitStopsDeps
  isStillStopped: (stop: ClaudeLimitStoppedAgent) => boolean
  resume: (stop: ClaudeLimitStoppedAgent, move?: Move) => Promise<void>
}) {
  const { deps, isStillStopped, resume } = options
  // Why: a stop during a switch still settling is taken on by the switch itself.
  let settledAccount = deps.activeAccountId()
  const followedLate = new Set<string>()

  // Why: an agent keeps the account it started on after a switch; its stop belongs to that account.
  const knownAccount = (kind: ClaudeLimitStoppedAgent['kind'], key: string) =>
    kind === 'terminal' ? deps.terminalAccountId?.(key) : deps.nativeChatAccountId?.(key)

  const accountOf = (kind: ClaudeLimitStoppedAgent['kind'], key: string): string | null => {
    const own = knownAccount(kind, key)
    return own === undefined ? deps.activeAccountId() : own
  }

  const moveToActive = async (stop: ClaudeLimitStoppedAgent): Promise<ClaudeTerminalMove> => {
    const account = knownAccount('terminal', stop.key)
    if (account === undefined) {
      if (deps.terminalIsOpen?.(stop.key) === false) {
        return 'gone'
      }
      return claudeLimitStopIsAuth(stop) ? 'stays' : 'restarted'
    }
    return account === deps.activeAccountId()
      ? 'restarted'
      : ((await deps.moveTerminal?.(stop.key)) ?? 'stays')
  }

  // Why: the nudge is Esc, text and Enter; over the owner's unsent text it would lose or send it.
  const mayType = async (stop: ClaudeLimitStoppedAgent, before: string | null | undefined) => {
    const draft = (await deps.terminalHoldsDraft?.(stop.key)) ?? null
    // A restarted pane that refused its prompt may be held by typing, so there it must be readable.
    const restarted = before !== undefined && before !== deps.activeAccountId()
    return draft === null ? !restarted || !deps.terminalHoldsDraft : !draft
  }

  // Why: one restart at a time, and a switch made meanwhile takes on a pane the earlier one left.
  let terminalMoves: Promise<void> = Promise.resolve()
  const follow = (
    stop: ClaudeLimitStoppedAgent,
    whenItStays: ClaudeTerminalMove = 'stays'
  ): Promise<void> => {
    if (stop.kind !== 'terminal' || !deps.terminalAccountId) {
      return resume(stop)
    }
    terminalMoves = terminalMoves.then(async () => {
      if (isStillStopped(stop)) {
        await resume(stop, async () => {
          const before = knownAccount('terminal', stop.key)
          const outcome = await moveToActive(stop)
          const moved = outcome === 'stays' ? whenItStays : outcome
          return moved === 'restarted' && !(await mayType(stop, before)) ? 'stays' : moved
        })
      }
    })
    return terminalMoves
  }

  return {
    ofTerminal: (paneKey: string) => accountOf('terminal', paneKey),
    ofNativeChat: (sessionId: string) => accountOf('native-chat', sessionId),

    async followSwitch(
      due: readonly ClaudeLimitStoppedAgent[],
      activeAccountId: string | null
    ): Promise<void> {
      settledAccount = activeAccountId
      followedLate.clear()
      await Promise.all(due.map((stop) => follow(stop)))
    },

    /** The owner says the sign-in is fixed: a terminal that cannot move is nudged where it is. */
    async followOrNudge(due: readonly ClaudeLimitStoppedAgent[]): Promise<void> {
      await Promise.all(due.map((stop) => follow(stop, 'restarted')))
    },

    /** Refused on an account the switch already left: no later switch may come, so follow it now. */
    followLate(stop: ClaudeLimitStoppedAgent): void {
      const id = `${stop.kind}:${stop.key}`
      const active = deps.activeAccountId()
      const own = knownAccount(stop.kind, stop.key)
      if (
        !claudeLimitStopIsAuth(stop) ||
        !claudeLimitStopOnBaseSignIn(stop) ||
        own === undefined ||
        own === active ||
        settledAccount !== active ||
        followedLate.has(id)
      ) {
        return
      }
      followedLate.add(id)
      deps.scheduleLateFollow?.(async () => {
        if (isStillStopped(stop)) {
          await follow(stop)
        }
      })
    }
  }
}
