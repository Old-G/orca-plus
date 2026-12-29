import {
  isFinalAutomationRunStatus,
  type AutomationRun,
  type ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import type { PulseDraft } from '#shared/pulse-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

const RUN_WATCH_LIMIT_MS = 6 * 60 * 60 * 1000
const PENDING_CARD_RECHECK_MS = 60_000

export type RunApprovalCards = Pick<
  OrcaRuntimeService,
  'pulseListDrafts' | 'pulseListDraftsTouching'
>

type RunLink = Pick<AutomationRun, 'terminalPaneKey' | 'chatSessionId'>

function isRunCard({ source, call }: PulseDraft, run: RunLink): boolean {
  return (
    source === 'gate' &&
    Boolean(
      (call?.paneKey && call.paneKey === run.terminalPaneKey) ||
      (call?.agentSessionId && call.agentSessionId === run.chatSessionId)
    )
  )
}

function readRunCards(run: RunLink, read: () => PulseDraft[] | undefined): PulseDraft[] {
  try {
    return (read() ?? []).filter((card) => isRunCard(card, run))
  } catch (error) {
    console.warn('[automations] approval cards could not be read:', error)
    return []
  }
}

export function pendingRunCard(
  cards: Partial<RunApprovalCards> | undefined,
  run: RunLink
): PulseDraft | null {
  return readRunCards(run, () => cards?.pulseListDrafts?.('pending'))[0] ?? null
}

/** Open run lists reread when a card starts or stops holding a run. */
export function createHeldRunNotices(
  liveRuns: () => readonly ReadonlyAutomationRun[],
  announce: (automationId: string) => void
): (pending: readonly PulseDraft[]) => void {
  let held = new Map<string, string>()
  return (pending) => {
    if (pending.length === 0 && held.size === 0) {
      return
    }
    const next = new Map<string, string>()
    for (const run of pending.length > 0 ? liveRuns() : []) {
      if (!isFinalAutomationRunStatus(run.status) && pending.some((card) => isRunCard(card, run))) {
        next.set(run.id, run.automationId)
      }
    }
    const changed = [...held, ...next].filter(([id]) => held.has(id) !== next.has(id))
    held = next
    for (const automationId of new Set(changed.map(([, id]) => id))) {
      announce(automationId)
    }
  }
}

/** The 6h watch limit of a run, held while its Approve card waits. Read from the stored cards, so a
 *  restart reaches the same answer. */
export class RunWatchDeadline {
  nextCheckAt: number
  private readonly base: number
  /** Cards raised earlier belong to another turn of the same chat. */
  cardsSince = 0

  constructor(
    startedAt: number,
    private readonly cards: Partial<RunApprovalCards> | undefined,
    private readonly run: RunLink | undefined
  ) {
    this.base = startedAt + RUN_WATCH_LIMIT_MS
    this.nextCheckAt = this.base
  }

  expired(): boolean {
    const now = Date.now()
    if (now < this.nextCheckAt) {
      return false
    }
    const { run } = this
    if (!run) {
      return true
    }
    const pending = readRunCards(run, () => this.cards?.pulseListDrafts?.('pending'))
    if (pending.some((card) => card.createdAt >= this.cardsSince)) {
      this.nextCheckAt = now + PENDING_CARD_RECHECK_MS
      return false
    }
    this.nextCheckAt = this.limitAfterDecisions(run)
    return now >= this.nextCheckAt
  }

  /** Each card that was waiting when the limit came moves it to 6h after its decision. */
  private limitAfterDecisions(run: RunLink): number {
    const decided = readRunCards(run, () => this.cards?.pulseListDraftsTouching?.([], this.base))
    let limit = this.base
    for (const card of decided.toSorted((a, b) => a.createdAt - b.createdAt)) {
      if (card.createdAt >= this.cardsSince && card.createdAt <= limit && card.updatedAt > limit) {
        limit = card.updatedAt + RUN_WATCH_LIMIT_MS
      }
    }
    return limit
  }
}
