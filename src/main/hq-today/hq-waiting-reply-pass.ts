import { holdWaiting, holdAnswer } from './hq-incoming-hold'
// Custom build (hq-reply-approve): what the owner's buttons on an answer do — pass it to the chat
// that waits, or skip it. Either way the answer counts as handled and leaves the bell.
import type { HqWaitingReplyPassResult } from '../../shared/hq-waiting-reply-bell'
import {
  conflictingSlackReply,
  hqWaitingReplyPrompt,
  isHqReactionReply,
  parseSlackMessageRef,
  parseSlackThreadRef
} from '../../shared/hq-waiting-replies'
import type { PulseWaiting } from '../../shared/pulse-types'
import type {
  WaitingAdmission,
  WaitingReceipt
} from '../orca-plus/waiting-replies/waiting-reply-admission'
import type { HqAnswerPass } from './hq-intake-answers'

export type HqWaitingReplyPassDeps = {
  listOpen: () => PulseWaiting[]
  expectedSessionId?: string
  receipt?: (waiting: PulseWaiting) => Promise<WaitingReceipt>
  deliver: (
    waiting: PulseWaiting,
    prompt: string,
    valid: () => boolean
  ) => Promise<WaitingAdmission>
  /** `skipped` (router v3 T2b): handled without reaching a chat; `to`: the chat that took it, when not
   *  the asker's line. */
  markDelivered: (id: string, replyTs: string | undefined, skipped?: boolean, to?: string) => void
  /** Custom build (hq-request-ledger): the live end of the chat's handoff chain. */
  liveChat?: (sessionId: string) => string
  answerTarget?: (
    id: string,
    ts: string
  ) => { sessionId: string; memory: string; room?: string; assignment?: string } | null
  /** Owner 09.12: the chat the router itself already sent this answer's Slack message to; null for none. */
  routerSent?: (waiting: PulseWaiting) => string | null
  /** The person changed the message after the answer was kept. */
  answerEdited?: (waitingId: string, replyTs: string) => boolean
  /** The workspace a closed chat is brought back in; the live end of a handoff may be in another one. */
  worktreeOf?: (sessionId: string) => string | null
  log?: (message: string) => void
}

/** Owner 09.12: `routerSent` from the router's lookup — the answer's Slack message by the channel its link
 *  (else the question's place) names. A reaction answer is no one's message and never matches. */
export function hqWaitingRouterSent(
  sentMessage: (channel: string | null, ts: string) => string | null
): (waiting: PulseWaiting) => string | null {
  return (waiting) => {
    if (!waiting.replyTs || isHqReactionReply(waiting)) {
      return null
    }
    const channel =
      parseSlackMessageRef(waiting.replyLink)?.channel ??
      parseSlackThreadRef(waiting.sourceRef)?.channel ??
      null
    // Why every part to one chat (Codex 09.12): an answer of several messages no one chat got whole goes
    // whole to the chat that asked — a repeat there costs less than a lost message.
    const chat = sentMessage(channel, waiting.replyTs)
    const others = (waiting.replyParts ?? []).filter((ts) => ts !== waiting.replyTs)
    return chat && others.every((ts) => sentMessage(channel, ts) === chat) ? chat : null
  }
}

/** `replyTs`: the answer the owner was shown; a newer one waits for its own card. */
function pending(
  deps: HqWaitingReplyPassDeps,
  waitingId: string,
  replyTs: string | undefined
): PulseWaiting | null {
  const waiting = deps.listOpen().find((entry) => entry.id === waitingId)
  return waiting?.repliedAt &&
    waiting.replyDeliveredAt === null &&
    (replyTs === undefined || waiting.replyTs === replyTs)
    ? waiting
    : null
}

// Why: Pass in the card and in the bell at once must not send the answer twice.
const passing = new Set<string>()

export async function holdAnswerRecovery<T>(id: string, run: () => Promise<T>): Promise<T | null> {
  if (passing.has(id)) {
    return null
  }
  passing.add(id)
  try {
    return await run()
  } finally {
    passing.delete(id)
  }
}

/** `chat-closed`: the chat has no live session now; the caller reopens it and tries again. */
export async function passHqWaitingReply(
  deps: HqWaitingReplyPassDeps,
  waitingId: string,
  replyTs?: string,
  // Custom build (hq-plus-person-replies): the routing rule frames the answer as passed by rule.
  prompt: (waiting: PulseWaiting) => string = hqWaitingReplyPrompt
): Promise<HqWaitingReplyPassResult> {
  const waiting = passing.has(waitingId) ? null : pending(deps, waitingId, replyTs)
  if (
    !waiting ||
    holdWaiting(waiting) ||
    conflictingSlackReply(waiting.sourceRef, waiting.replyLink)
  ) {
    return { ok: false, reason: 'gone' }
  }
  const sameAnswer = () => {
    const current = pending(deps, waiting.id, waiting.replyTs ?? undefined)
    return current &&
      !holdWaiting(current) &&
      current.reply === waiting.reply &&
      current.repliedAt === waiting.repliedAt &&
      current.replyLink === waiting.replyLink
      ? current
      : null
  }
  passing.add(waitingId)
  try {
    // A committed admission survives loss of the asker's room or a forked handoff.
    const prior = deps.receipt ? await deps.receipt(waiting) : false
    const current = deps.receipt ? sameAnswer() : waiting
    if (!current) {
      return { ok: false, reason: 'gone' }
    }
    const sentTo = prior ? prior.sessionId : deps.routerSent?.(current)
    if (sentTo) {
      if (deps.expectedSessionId !== undefined && sentTo !== deps.expectedSessionId) {
        return { ok: false, reason: 'gone', alreadyRoutedElsewhere: true }
      }
      deps.markDelivered(waiting.id, waiting.replyTs ?? undefined, false, sentTo)
      deps.log?.(`${waiting.id} already accepted by ${sentTo}`)
      return prior || deps.answerTarget ? { ok: true, deliveredTo: sentTo } : { ok: true }
    }
    const asker = waiting.agentSessionId
    if (prior === null || !asker || current.agentSessionId !== asker) {
      return { ok: false, reason: 'no-chat' }
    }
    // Custom build (hq-request-ledger): the chat that asked may have handed its work on — the
    // answer goes to the chat that continues it (handoffs and Lead handovers, router v3 T3).
    const exact = deps.answerTarget?.(waiting.id, waiting.replyTs ?? '')
    if (deps.answerTarget && !exact) {
      // Why not `noTarget`: another chat would get the words the person has changed since. Not `gone`
      // either: a 👾 reads that as already delivered.
      return deps.answerEdited?.(waiting.id, waiting.replyTs ?? '')
        ? { ok: false, reason: 'no-chat', edited: true }
        : { ok: false, reason: 'no-chat', noTarget: true }
    }
    const live = exact?.sessionId ?? deps.liveChat?.(asker) ?? asker
    if (
      deps.expectedSessionId !== undefined &&
      (waiting.agentSessionId !== deps.expectedSessionId || live !== deps.expectedSessionId)
    ) {
      return { ok: false, reason: 'gone' }
    }
    // Router v3 T3 (03.12): never back to the asker once it handed its work on — it only passed the
    // answer on again (two hops); a successor that cannot take it is the caller's (its Lead, the project).
    // T14b (Codex 11.12, a repeat): a pass starts no chat — no cold handoff here. A new chat is only the
    // caller's last step, after the closed chat itself, its open Lead and the project's chat were tried.
    const body = [exact?.memory, prompt(waiting)].filter(Boolean).join('\n')
    const valid = () => {
      const latest = sameAnswer()
      if (!latest || latest.agentSessionId !== asker || deps.routerSent?.(latest)) {
        return false
      }
      const target = deps.answerTarget?.(waiting.id, waiting.replyTs ?? '')
      return exact
        ? target?.sessionId === live &&
            target.room === exact.room &&
            target.memory === exact.memory &&
            target.assignment === exact.assignment
        : (deps.liveChat?.(asker) ?? asker) === live
    }
    const delivered = await deps.deliver({ ...waiting, agentSessionId: live }, body, valid)
    if (delivered === null) {
      return { ok: false, reason: 'no-chat' }
    }
    if (!delivered) {
      const liveWorktreeId = deps.worktreeOf?.(live)
      return {
        ok: false,
        reason: 'chat-closed',
        liveSessionId: live,
        ...(liveWorktreeId ? { liveWorktreeId } : {}),
        prompt: body
      }
    }
    const destination = delivered === true ? live : delivered.sessionId
    if (deps.expectedSessionId !== undefined && destination !== deps.expectedSessionId) {
      return { ok: false, reason: 'gone', alreadyRoutedElsewhere: true }
    }
    if (destination === waiting.agentSessionId && delivered === true) {
      deps.markDelivered(waiting.id, waiting.replyTs ?? undefined)
    } else {
      deps.markDelivered(waiting.id, waiting.replyTs ?? undefined, false, destination)
    }
    return exact || delivered !== true ? { ok: true, deliveredTo: destination } : { ok: true }
  } finally {
    passing.delete(waitingId)
  }
}

/** `delivered` (router v3 T2b): the owner sent the answer to a chat himself (Send to…, New chat);
 *  `to` is that chat, null when the launch did not name it. */
export function skipHqWaitingReply(
  deps: HqWaitingReplyPassDeps,
  waitingId: string,
  replyTs?: string,
  delivered: false | { to: string | null } = false
): void {
  // Why (Codex r2): a Skip that landed while the owner's Send to… was in flight leaves the answer
  // delivered-and-skipped; a real delivery still upgrades it, so it skips the pending check (the store guards).
  if (
    holdAnswer(waitingId, replyTs ?? '') ||
    (!replyTs && deps.listOpen().some((w) => w.id === waitingId && holdWaiting(w)))
  ) {
    return
  }
  if (delivered && delivered.to) {
    // Why (Codex 04.12): the chat the owner picked has it, not the asker — a 👾 nearby points there.
    deps.markDelivered(waitingId, replyTs, false, delivered.to)
  } else if (delivered || pending(deps, waitingId, replyTs)) {
    // Why (router v3 T2b): no chat has a skipped answer — a 👾 near it is not «Already in work»; nor
    // does one no chat is known to have.
    deps.markDelivered(waitingId, replyTs, true)
  }
}

/** Router v2 T7: what a 👾's pass of an answer came to. Fix 05.12: `gone` splits — `delivered` when the
 *  answer had reached its chat before the 👾 was made (a pass by Orca+; a skipped one reached none), so
 *  the 👾 is routed; any other `gone` routes nothing. Codex P1: «before the 👾» is judged by the
 *  reaction's lower bound `markedAfter`, not by this poll — a pass that ended between the 👾 and the
 *  poll answered that 👾; with no bound known, nothing is routed. */
export function hqMarkedAnswerOutcome(
  pass: HqWaitingReplyPassResult,
  before: PulseWaiting | null,
  replyTs: string,
  markedAfter: number | null = null
): HqAnswerPass {
  if (pass.ok) {
    return 'passed'
  }
  const delivered =
    pass.reason === 'gone' &&
    !!before &&
    before.replyDeliveredAt !== null &&
    markedAfter !== null &&
    before.replyDeliveredAt < markedAfter &&
    !before.replySkipped &&
    before.replyTs === replyTs
  return delivered ? 'delivered' : pass.reason
}
