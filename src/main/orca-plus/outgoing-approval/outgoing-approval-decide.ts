// Custom build (outgoing-footer, outgoing-venue): the owner's answer to a held call as the card gave
// it — with or without the footer, into a thread, or moved to the task or to Slack — turned into the
// gate's decision and the history's record.
import type { OutgoingApprovalContext } from '../../../shared/outgoing-approval/outgoing-approval-bell'
import type {
  OutgoingApprovalChoice,
  OutgoingApprovalOptions,
  OutgoingWorkOptions
} from '../../../shared/outgoing-approval/outgoing-approval-options'
import type { OutgoingWorkPlan } from './outgoing-work'
import { outgoingFooterFor } from '../../../shared/outgoing-approval/outgoing-footer'
import { parseClickUpTaskReference } from '../../../shared/clickup-task-reference'
import { outgoingSentContext } from '../../../shared/outgoing-approval/outgoing-sent-context'
import {
  outgoingMove,
  outgoingMoveReason,
  outgoingThreadChoices
} from '../../../shared/outgoing-approval/outgoing-venue'
import type {
  PulseApprovalOutcome,
  PulseDecision,
  PulseDraft,
  PulseWaiting
} from '../../../shared/pulse-types'
import { isSlackOwnerPostable } from '../../../shared/outgoing-approval/outgoing-slack-owner-post'
import {
  isStandingRuleEligible,
  type StandingRuleAction
} from '../../../shared/outgoing-approval/outgoing-standing-rules'
import { GATE_OWN_FINGERPRINT, type OutgoingApprovalGate } from './outgoing-approval-gate'
import type { MovedApprovals } from './outgoing-moved-approvals'

const RECENT_DECISIONS = 200

export type OutgoingDecideDeps = {
  gate: OutgoingApprovalGate
  context: (draftId: string) => OutgoingApprovalContext | undefined
  workspaceOf: (agentSessionId: string) => string | null
  /** Custom build (hq-request-ledger): the HQ project of the chat that made the call. */
  projectOf?: (chat: {
    worktreeId: string | null
    sessionId: string | null
    cwd: string | null
  }) => string | null
  moved: MovedApprovals
  decisions: (limit: number) => PulseDecision[]
  waitings: () => PulseWaiting[]
  now?: () => number
  /** Custom build (router v2 T1): the works the card offers for a call, the same for one card. */
  workPlan?: (draft: PulseDraft) => OutgoingWorkPlan | null
  /** The name of a work's Lead, for the footer of a work other than the sender's. */
  workLeadName?: (work: string) => string | null
  /** Custom build (slack-owner-post, owner 30.11): posts an approved Slack send as the owner, footer in a
   *  context block; resolves to what the agent hears instead, or null to let its own call send it. */
  ownerPost?: (
    decided: PulseDraft,
    release: { footer: string | null; threadTs: string | null }
  ) => Promise<string | null>
  /** Custom build (HX T2c): keeps the owner's «Always for this» rule from an Approve. */
  saveRule?: (rule: { service: string; operation: string; target: string; draftId: string }) => void
}

/** Custom build (HX T2c): the held call as a standing rule sees it. */
export function standingRuleActionOf(draft: PulseDraft): StandingRuleAction | null {
  const call = draft.call
  return call
    ? {
        service: call.service,
        operation: call.operation,
        target: draft.target,
        draftKind: draft.kind,
        editField: call.editField,
        entityType: call.toolInput.entity_type,
        threadTs: call.toolInput.thread_ts
      }
    : null
}

/** Whom «Always for this» covers, as the card names it; null when the owner could not tell. A ClickUp
 *  comment's rule is its task id (owner 11.12) — the card shows the id, and the task's name beside it
 *  when the chat's task is that one. */
function standingRuleTargetName(
  draft: PulseDraft,
  context: OutgoingApprovalContext
): string | null {
  if (draft.kind === 'clickup-comment') {
    const id = draft.target?.trim()
    if (!id) {
      return null
    }
    const task = context.task
    const same = task && (task.id === id || Boolean(task.url?.includes(id)))
    return same && task?.name ? `task ${id} · ${task.name}` : `task ${id}`
  }
  // Why not «a group DM»: every group DM is named so; the owner could not tell which one he allows.
  return context.targetName && context.targetName !== 'a group DM' ? context.targetName : null
}

/** Whether the card may offer «Always for this»: a plain message to a known addressee, not Orca+'s own. */
export function offersStandingRule(draft: PulseDraft): boolean {
  const action = standingRuleActionOf(draft)
  return (
    action !== null &&
    !draft.fingerprint?.startsWith(GATE_OWN_FINGERPRINT) &&
    isStandingRuleEligible(action)
  )
}

/** The footer context with a work: its id; for a work not the sender's, that work's chat and Lead,
 *  so the reader sees whose work the message is (router v2 T1). */
function withWork(
  draft: PulseDraft,
  context: OutgoingApprovalContext,
  work: OutgoingWorkPlan['choices'][number] | null,
  deps: Pick<OutgoingDecideDeps, 'workLeadName'>
): OutgoingApprovalContext & { workId?: string | null } {
  if (!work) {
    return context
  }
  const own = context.taskId ?? draft.call?.agentSessionId ?? null
  return work.id === own
    ? { ...context, workId: work.id }
    : {
        ...context,
        workId: work.id,
        chatName: work.title,
        leadName: deps.workLeadName?.(work.id) ?? null
      }
}

function workOptions(
  draft: PulseDraft,
  context: OutgoingApprovalContext,
  plan: OutgoingWorkPlan | null,
  deps: Pick<OutgoingDecideDeps, 'workLeadName'>
): OutgoingWorkOptions | null {
  if (!plan || !outgoingFooterFor(draft, context)) {
    return null
  }
  return {
    current: plan.current,
    suggested: plan.suggested,
    choices: plan.choices.map((choice) => ({
      ...choice,
      footer: outgoingFooterFor(draft, withWork(draft, context, choice, deps))
    }))
  }
}

/** The work the owner's choice names, from what the card offered; the card's default without one. */
function chosenWork(
  plan: OutgoingWorkPlan | null,
  choice: OutgoingApprovalChoice,
  id: string
): OutgoingWorkPlan['choices'][number] | null {
  if (!plan) {
    return null
  }
  const wanted = choice.workId ?? plan.current
  const found = plan.choices.find((entry) => entry.id === wanted)
  if (!found) {
    // Why refuse: binding another work than the one he picked would route its answers wrong.
    throw new Error(
      `outgoing-approval: ${id} cannot be bound to work ${wanted} — it is no longer offered; pick again`
    )
  }
  return found
}

export function outgoingApprovalOptions(
  draft: PulseDraft,
  context: OutgoingApprovalContext,
  deps: Pick<OutgoingDecideDeps, 'decisions' | 'waitings' | 'now' | 'workPlan' | 'workLeadName'>
): OutgoingApprovalOptions {
  const plan = deps.workPlan?.(draft) ?? null
  const work = workOptions(draft, context, plan, deps)
  // Why a name only: the owner must see whom «Always» covers, and a bare id tells him nothing.
  const name = standingRuleTargetName(draft, context)
  const always = offersStandingRule(draft) && name ? { targetName: name } : null
  return {
    always,
    work,
    source: context.source ?? null,
    footer:
      work?.choices.find((choice) => choice.id === work.current)?.footer ??
      outgoingFooterFor(draft, context),
    move: outgoingMove(draft, context.task ?? null),
    threads: outgoingThreadChoices(
      draft,
      deps.decisions(RECENT_DECISIONS),
      deps.waitings(),
      (deps.now ?? Date.now)()
    )
  }
}

/** Custom build (hq-plus-ui): «Tell agent» on a held message — not sent, the owner's words instead. */
export function outgoingNoteReason(note: string): string {
  return [
    'The user has not sent this yet. They tell you:',
    '"""',
    note,
    '"""',
    'Change the message as they ask and send it again; it will be held for their approval again.'
  ].join('\n')
}

/** Returns the draft as decided and the outcome the gate recorded. */
export function decideOutgoingCall(
  deps: OutgoingDecideDeps,
  id: string,
  outcome: PulseApprovalOutcome,
  editedText: string | undefined,
  choice: OutgoingApprovalChoice,
  by: { ruleId: string } | null = null
): { decided: PulseDraft; outcome: PulseApprovalOutcome } {
  const draft = deps.gate.pending().find((held) => held.id === id)
  const context = deps.context(id)
  const move =
    choice.moveTo && draft && outcome !== 'rejected'
      ? outgoingMove(draft, context?.task ?? null)
      : null
  if (choice.moveTo && move?.to !== choice.moveTo) {
    throw new Error(`outgoing-approval: ${id} cannot be moved to ${choice.moveTo}`)
  }
  const recorded: PulseApprovalOutcome = move ? 'rejected' : outcome
  // Custom build (router v2 T1): his Approve confirms the card's work, his pick on it rebinds.
  const plan = draft && !move && recorded !== 'rejected' ? (deps.workPlan?.(draft) ?? null) : null
  const work = chosenWork(plan, choice, id)
  const workId = work?.id ?? null
  // Why: the footer goes unless the owner unticked it; a moved message gets it where it lands.
  const footer =
    draft && !move && recorded !== 'rejected' && choice.footer !== false
      ? outgoingFooterFor(draft, withWork(draft, context ?? {}, work, deps))
      : null
  const threadTs = move || recorded === 'rejected' ? null : (choice.threadTs ?? null)
  const movedText = move && draft ? (editedText?.trim() ? editedText : draft.body) : null
  // Why not Orca+'s own calls: runOwnCall posts those, and no hook waits for them.
  const ownerPost =
    deps.ownerPost &&
    draft &&
    !move &&
    recorded !== 'rejected' &&
    !draft.fingerprint?.startsWith(GATE_OWN_FINGERPRINT) &&
    isSlackOwnerPostable(draft.call)
      ? deps.ownerPost
      : null
  const decided = deps.gate.decide(
    id,
    recorded,
    recorded === 'edited' ? editedText : undefined,
    (held) => {
      const sessionId = held.call?.agentSessionId ?? null
      const worktreeId = sessionId ? deps.workspaceOf(sessionId) : null
      return outgoingSentContext(held, context, {
        worktreeId,
        footer,
        threadTs,
        movedTo: move?.to ?? null,
        hqProject: deps.projectOf?.({ worktreeId, sessionId, cwd: held.call?.cwd ?? null }) ?? null,
        workId,
        standingRuleId: by?.ruleId ?? null
      })
    },
    {
      footer,
      threadTs,
      ...(ownerPost
        ? { post: (decided: PulseDraft) => ownerPost(decided, { footer, threadTs }) }
        : {}),
      denyReason:
        move && movedText !== null
          ? outgoingMoveReason(move, movedText)
          : recorded === 'rejected' && choice.note
            ? outgoingNoteReason(choice.note)
            : null
    }
  )
  // Custom build (HX T2c): only a plain Approve keeps «Always» — an edit or a move is a one-off.
  // Why no thread at all, the call's own or one picked on the card (HX T11b): a rule names the channel
  // only, so it would pass a top-level post there too; offersStandingRule refuses the call's own.
  if (
    choice.always &&
    draft &&
    !by &&
    !move &&
    threadTs === null &&
    recorded === 'approved' &&
    offersStandingRule(draft)
  ) {
    saveStandingRule(deps, draft)
  }
  const agentSessionId = draft?.call?.agentSessionId
  if (move && movedText !== null && agentSessionId) {
    const taskUrl = move.task?.url ?? null
    // Why: a comment may name the task by its custom id or by the id its link carries.
    const linkedId = taskUrl ? parseClickUpTaskReference(taskUrl)?.id : null
    deps.moved.add({
      agentSessionId,
      to: move.to,
      text: movedText,
      footer: choice.footer !== false,
      taskIds: move.to === 'clickup' ? [move.task.id, ...(linkedId ? [linkedId] : [])] : [],
      allowed:
        move.to === 'clickup'
          ? { mentions: true, links: [] }
          : { mentions: false, links: taskUrl ? [taskUrl] : [] }
    })
  }
  return { decided, outcome: recorded }
}

function saveStandingRule(deps: OutgoingDecideDeps, draft: PulseDraft): void {
  const action = standingRuleActionOf(draft)
  const target = action?.target?.trim()
  if (!action || !target || !deps.saveRule) {
    return
  }
  try {
    deps.saveRule({
      service: action.service,
      operation: action.operation,
      target,
      draftId: draft.id
    })
  } catch (error) {
    // Why not throw: the message is approved already; only the next card comes back.
    console.warn('[outgoing-approval] «Always for this» rule not kept:', draft.id, error)
  }
}

/** Custom build (HX T2c): whether a standing rule may approve this held call without his card. False
 *  when it is no longer held, or the chat's task says the question belongs in ClickUp (team text rule) —
 *  the card offers that move. The Approve itself goes through decideOutgoingCall with `by`, so the
 *  footer is added as on any Approve. */
export function standingRuleApplies(
  deps: Pick<OutgoingDecideDeps, 'gate' | 'context'>,
  id: string
): boolean {
  const draft = deps.gate.pending().find((held) => held.id === id)
  return (
    draft !== undefined &&
    offersStandingRule(draft) &&
    outgoingMove(draft, deps.context(id)?.task ?? null)?.to !== 'clickup'
  )
}
