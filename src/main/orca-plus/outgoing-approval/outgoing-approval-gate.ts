// Custom build (outgoing-approval): holds an agent's outgoing tool call as a pulse draft until the owner
// decides in the desktop bell or on an authorized phone. The agent hook cannot decide.
import type { PhoneDecision } from '../pulse/pulse-decisions'
import { classifyOutgoingToolCall } from '../../../shared/outgoing-approval/outgoing-action-classifier'
import { clickUpCommentAction } from '../../../shared/outgoing-approval/outgoing-clickup-any-comment'
import type {
  OutgoingAction,
  OutgoingDraftCall
} from '../../../shared/outgoing-approval/outgoing-action'
import type { OutgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import type {
  OutgoingStandingRule,
  StandingRuleAction
} from '../../../shared/outgoing-approval/outgoing-standing-rules'
import type { PulseApprovalOutcome, PulseDraft } from '../../../shared/pulse-types'
import type { PulseDb } from '../pulse/pulse-db'
import type { DraftOwnerPost } from '../pulse/pulse-drafts'

import { differsFromHeld } from './outgoing-gate-call'
import {
  journalAutoApproved,
  passesAutoApproved,
  wasAutoApproved,
  type AutoApproveCheck
} from './outgoing-auto-approve-journal'
import type { ClaudeRun } from './outgoing-claude-run'
import type { OutgoingJudge } from './outgoing-judge'
import {
  field,
  refuseClipped,
  stringField,
  plainObject,
  preToolUse,
  UNKNOWN_REASON,
  replyFor,
  type GateRelease,
  type GateReply,
  type GateSubmission
} from './outgoing-gate-reply'
export {
  approvedToolInput,
  type GateHookOutput,
  type GateRelease,
  type GateReply,
  type GateSubmission
} from './outgoing-gate-reply'

export const GATE_DRAFT_SOURCE = 'gate'
/** R5a: the fingerprint prefix of a call Orca+ itself makes (outgoing-own-calls). */
export const GATE_OWN_FINGERPRINT = 'own:'

type GateDeps = {
  db: () => PulseDb
  now?: () => number
  /** How long one wait request is held before the hook asks again. */
  holdMs?: number
  /** A pending call nobody has polled for this long belongs to a hook that is gone. */
  abandonAfterMs?: number
  onChanged?: () => void
  /** Custom build (clickup-untagged-nudge): why to hand a call back once, or null to judge it as usual. */
  nudge?: (toolName: string, toolInput: Record<string, unknown>) => string | null
  /** Custom build (HX T2c): the owner's «Always for this» rule this call falls under, or null. */
  standingRule?: (action: StandingRuleAction) => OutgoingStandingRule | null
  /** Custom build (auto-approve, owner 21.12): true lets the call pass with no card, kept in the journal. */
  autoApprove?: AutoApproveCheck
  /** Custom build (approve-judge, owner 01.01): reads a held call before its card; null → card at once. */
  judge?: OutgoingJudge
}

const DEFAULT_HOLD_MS = 25_000
const DEFAULT_ABANDON_AFTER_MS = 120_000

export class OutgoingApprovalGate {
  private readonly waiters = new Map<string, Set<() => void>>()
  private readonly lastSeen = new Map<string, number>()
  // Why: a dropped card must not read to the agent as the owner's rejection.
  private readonly abandoned = new Set<string>()
  // Why: held until the hook takes its answer; a restart in between sends the call as approved, bare.
  private readonly releases = new Map<string, GateRelease>()
  private lastSweepAt: number
  private readonly now: () => number
  private readonly holdMs: number
  private readonly abandonAfterMs: number
  private readonly startedAt: number
  // Why: a nudge goes back once; the same call sent again is the agent's answer that no tag is needed.
  private readonly nudged = new Set<string>()
  // Why (slack-owner-post): while Orca+ posts an approved call itself, its hook waits — an answer then
  // would let the agent send the same message a second time.
  private readonly posting = new Map<string, Promise<void>>()
  // Custom build (HX T2c): held calls an «Always for this» rule approves once they are named — no card
  // in the bell meanwhile; a call whose auto-approve fails is dropped from here and gets its card.
  private readonly ruled = new Map<string, OutgoingStandingRule>()

  // Custom build (approve-judge): held calls a model is reading now; no card in the bell meanwhile.
  private readonly judging = new Set<string>()

  constructor(private readonly deps: GateDeps) {
    this.now = deps.now ?? Date.now
    this.holdMs = deps.holdMs ?? DEFAULT_HOLD_MS
    this.abandonAfterMs = deps.abandonAfterMs ?? DEFAULT_ABANDON_AFTER_MS
    this.startedAt = this.now()
    this.lastSweepAt = this.startedAt
  }

  submit(submission: GateSubmission): GateReply {
    const { hook } = submission
    const toolName = stringField(hook, 'tool_name')
    const toolInput = plainObject(field(hook, 'tool_input'))
    if (stringField(hook, 'hook_event_name') !== 'PreToolUse' || !toolName || !toolInput) {
      return { state: 'pass' }
    }
    const nudge = this.deps.nudge?.(toolName, toolInput)
    const nudgeKey = `${stringField(hook, 'session_id') ?? ''}:${toolName}:${JSON.stringify(toolInput)}`
    if (nudge && !this.nudged.has(nudgeKey)) {
      this.nudged.add(nudgeKey)
      return { state: 'final', output: preToolUse('deny', nudge) }
    }
    const cwd = stringField(hook, 'cwd')
    const sessionId = stringField(hook, 'session_id')
    const { agentSessionId } = submission
    const movedComment = this.movedComment(toolName, toolInput, { agentSessionId, sessionId })
    const action = classifyOutgoingToolCall(toolName, toolInput, cwd) ?? movedComment
    if (!action) {
      return { state: 'pass' }
    }
    const toolUseId = stringField(hook, 'tool_use_id')
    const call: OutgoingDraftCall = {
      agent: submission.agent,
      toolName,
      toolInput,
      toolUseId,
      sessionId,
      cwd,
      paneKey: submission.paneKey,
      agentSessionId,
      service: action.service,
      operation: action.operation,
      editField: action.editField
    }
    const { record, created } = this.deps.db().addDraft({
      kind: action.draftKind,
      target: action.target,
      title: `${action.service} · ${action.operation}`,
      body: action.body,
      source: GATE_DRAFT_SOURCE,
      sourceRef: call.cwd,
      // Why: a hook re-submitting the same tool call after a reconnect finds its draft, not a new card.
      fingerprint: toolUseId ? `gate:${sessionId ?? ''}:${toolUseId}` : null,
      call
    })
    if (!created && differsFromHeld(record, call)) {
      return {
        state: 'final',
        output: preToolUse('deny', 'The action changed. Submit a new request for review.')
      }
    }
    // Why: a gateway call may hold the comment beside something the settings let through.
    const autoApprove = movedComment ? undefined : this.deps.autoApprove
    if (passesAutoApproved(this.deps.db(), autoApprove, action, call, record, created)) {
      return { state: 'pass' }
    }
    this.lastSeen.set(record.id, this.now())
    if (created) {
      const rule = this.ruleFor(
        { ...action, entityType: toolInput.entity_type, threadTs: toolInput.thread_ts },
        call
      )
      if (rule) {
        this.ruled.set(record.id, rule)
      } else if (!movedComment) {
        this.startJudging(record.id, call, submission.claudeRun ?? null)
      }
      this.deps.onChanged?.()
    }
    return this.replyFor(record)
  }

  /** R5a: what the owner's answer added to an own call (a thread), taken once to run it. */
  takeOwnRelease(id: string): GateRelease {
    const release = this.releases.get(id) ?? {}
    this.releases.delete(id)
    return release
  }

  async wait(id: string): Promise<GateReply> {
    const db = this.deps.db()
    let draft = db.getDraft(id)
    if (!draft?.call || draft.source !== GATE_DRAFT_SOURCE) {
      return { state: 'final', output: preToolUse('deny', UNKNOWN_REASON) }
    }
    this.lastSeen.set(id, this.now())
    if (draft.status === 'pending' || this.posting.has(id)) {
      await this.waitForChange(id)
      draft = db.getDraft(id) ?? draft
      this.lastSeen.set(id, this.now())
    }
    // Why not `allow`: the owner approved nothing here. The draft stays approved, so the same call asked
    // again passes as any auto-approved one.
    if (draft.status === 'approved' && wasAutoApproved(db, id)) {
      this.lastSeen.delete(id)
      return { state: 'final', output: {} }
    }
    return this.replyFor(draft)
  }

  /** The owner's answer from the bell; `editedText` replaces the call's editable field.
   *  `describe` names where the call goes and who sends it, kept with the decision. */
  decide(
    id: string,
    outcome: PulseApprovalOutcome,
    editedText?: string,
    describe?: (draft: PulseDraft) => OutgoingSentContext,
    release?: GateRelease,
    phone?: PhoneDecision
  ): PulseDraft {
    const db = this.deps.db()
    const draft = db.getDraft(id)
    if (!draft?.call || draft.source !== GATE_DRAFT_SOURCE) {
      throw new Error(`outgoing-approval: ${id} is not a held call`)
    }
    if (outcome === 'edited' && !draft.call.editField) {
      throw new Error(`outgoing-approval: ${id} has no editable text`)
    }
    if (outcome !== 'rejected') {
      refuseClipped(draft.call, outcome === 'edited' ? (editedText ?? draft.body) : draft.body)
    }
    const { draft: decided } = db.decideHeldDraft(
      id,
      outcome,
      outcome === 'edited' ? editedText : undefined,
      describe?.(draft) ?? null,
      phone
    )
    this.ruled.delete(id)
    if (release) {
      this.releases.set(id, release)
    }
    const post = outcome === 'rejected' ? null : release?.post
    // Why the note first: if Orca+ restarts mid-post, the hook asking again must not send it a second time.
    if (post && release && this.noteOwnerPost(id, { state: 'started' })) {
      this.posting.set(
        id,
        post(decided)
          .catch((error: unknown) => {
            console.warn('[outgoing-approval] own post failed; the agent sends it:', error)
            return null
          })
          .then((reason) => {
            release.sentReason = reason
            this.noteOwnerPost(id, reason ? { state: 'sent', reason } : { state: 'declined' })
            this.posting.delete(id)
            this.release(id)
          })
      )
      // Why: the card leaves the bell now; only the agent's answer waits for the post.
      this.deps.onChanged?.()
      return decided
    }
    this.release(id)
    return decided
  }

  /** Custom build (HX T2c): the rule that approves this held call without a card, if any. */
  standingRuleOf(id: string): OutgoingStandingRule | null {
    return this.ruled.get(id) ?? null
  }

  /** The call keeps its card after all (the rule could not approve it). */
  dropStandingRule(id: string): void {
    if (this.ruled.delete(id)) {
      this.deps.onChanged?.()
    }
  }

  /** Held calls that show a card: pending ones no standing rule is about to approve and no model reads. */
  pendingCards(): PulseDraft[] {
    return this.pending().filter(({ id }) => !this.ruled.has(id) && !this.judging.has(id))
  }

  /** Custom build (message-into-turn): whether a call of this chat waits for the owner now. */
  holdsChat(agentSessionId: string): boolean {
    return this.pending().some((draft) => draft.call?.agentSessionId === agentSessionId)
  }

  pending(): PulseDraft[] {
    return this.deps
      .db()
      .listDrafts('pending')
      .filter((draft) => draft.source === GATE_DRAFT_SOURCE && draft.call)
  }

  /** Custom build (approve-judge): only a clear pass on a call still held lets it go; all else shows the card. */
  private startJudging(id: string, call: OutgoingDraftCall, run: ClaudeRun | null): void {
    let reading: ReturnType<OutgoingJudge>
    try {
      reading = this.deps.judge?.(call, run) ?? null
    } catch (error) {
      console.warn('[outgoing-approval] judge failed; the call gets its card:', error)
      return
    }
    if (!reading) {
      return
    }
    this.judging.add(id)
    const startedAt = this.now()
    void reading
      .catch((error: unknown) => {
        console.warn('[outgoing-approval] judge failed; the call gets its card:', error)
        return { pass: false, why: 'failed' }
      })
      .then(({ pass, why }) => {
        const draft = pass ? this.deps.db().getDraft(id) : null
        // A call no longer pending is refused there.
        const passed = draft !== null && journalAutoApproved(this.deps.db(), draft, why)
        console.info(
          `[outgoing-approval] judge ${id}: ${passed ? 'pass' : 'card'} in ${this.now() - startedAt} ms`
        )
      })
      .catch((error: unknown) => console.warn('[outgoing-approval] judge not applied:', error))
      .finally(() => {
        this.judging.delete(id)
        this.release(id)
      })
  }

  /** Drops pending calls whose hook stopped asking — the agent was interrupted or its session ended. */
  sweepAbandoned(): number {
    const now = this.now()
    const sinceLastSweep = now - this.lastSweepAt
    this.lastSweepAt = now
    // Why: after the machine sleeps, hooks have been frozen too; their silence is not absence.
    if (sinceLastSweep > this.abandonAfterMs) {
      for (const draft of this.pending()) {
        this.lastSeen.set(draft.id, now)
      }
      return 0
    }
    const cutoff = now - this.abandonAfterMs
    let dropped = 0
    for (const draft of this.pending()) {
      // Why: nobody polls for Orca+'s own call; it waits for the owner as long as he needs.
      if (draft.fingerprint?.startsWith(GATE_OWN_FINGERPRINT)) {
        continue
      }
      if ((this.lastSeen.get(draft.id) ?? this.startedAt) < cutoff) {
        this.deps.db().abandonDraft(draft.id)
        this.abandoned.add(draft.id)
        this.ruled.delete(draft.id)
        this.lastSeen.delete(draft.id)
        this.release(draft.id)
        dropped += 1
      }
    }
    if (dropped > 0) {
      this.deps.onChanged?.()
    }
    return dropped
  }

  private replyFor(draft: PulseDraft): GateReply {
    return replyFor(draft, {
      db: this.deps.db(),
      posting: this.posting.has(draft.id),
      abandoned: this.abandoned.has(draft.id),
      lastSeen: this.lastSeen,
      releases: this.releases
    })
  }

  /** The card of a ClickUp comment in a chat the owner moved a message of: it may be that message with
   *  the tag forgotten. A lookup that fails gives the card. */
  private movedComment(
    toolName: string,
    toolInput: Record<string, unknown>,
    chat: Pick<OutgoingDraftCall, 'agentSessionId' | 'sessionId'>
  ): OutgoingAction | null {
    const action = clickUpCommentAction(toolName, toolInput)
    try {
      return action && this.deps.db().chatMovedMessage(chat) ? action : null
    } catch (error) {
      console.warn('[outgoing-approval] move lookup failed; the comment gets its card:', error)
      return action
    }
  }

  /** A rule lookup that fails keeps the card: the owner decides as usual. */
  private ruleFor(
    action: StandingRuleAction,
    call: OutgoingDraftCall
  ): OutgoingStandingRule | null {
    try {
      const rule = this.deps.standingRule?.(action) ?? null
      // Why: a rule names the task or channel; whom a moved message tags is the agent's pick.
      return rule && !this.deps.db().chatMovedMessage(call) ? rule : null
    } catch (error) {
      console.warn(
        '[outgoing-approval] standing rule lookup failed; the call keeps its card:',
        error
      )
      return null
    }
  }

  /** False when the note could not be kept; then Orca+ does not post, and the agent's call sends it. */
  private noteOwnerPost(id: string, note: DraftOwnerPost): boolean {
    try {
      this.deps.db().noteDraftOwnerPost(id, note)
      return true
    } catch (error) {
      console.warn('[outgoing-approval] owner post note not kept:', id, error)
      return false
    }
  }

  private waitForChange(id: string): Promise<void> {
    return new Promise((resolve) => {
      const set = this.waiters.get(id) ?? new Set()
      this.waiters.set(id, set)
      const done = (): void => {
        clearTimeout(timer)
        set.delete(done)
        if (set.size === 0) {
          this.waiters.delete(id)
        }
        resolve()
      }
      const timer = setTimeout(done, this.holdMs)
      set.add(done)
    })
  }

  private release(id: string): void {
    // Why: each waiter deletes only itself, which a Set iteration tolerates.
    for (const done of this.waiters.get(id) ?? []) {
      done()
    }
    this.deps.onChanged?.()
  }
}
