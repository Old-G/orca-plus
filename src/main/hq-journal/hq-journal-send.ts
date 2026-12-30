// Custom build (chat-send-anywhere): `orca chat send` — a message into a chat of any room, by its
// thread's `<project>/<task>` or its session id, with the quote of what it answers. A chat in the
// middle of its turn gets it queued for when the turn ends; a closed chat is brought back first.
// A Lead's messages from other chats are held and go in one turn (hq-lead-batch).
// Custom build (chat-send-live, A2): the CLI reaches an open chat only — a closed one on --revive.
// HX T1 (owner 10.12): a closed Lead is always brought back — a report to it never bounces.
// Custom build (hq-lead-of, A1): `lead` is the Lead of the sender's plan.
import { randomUUID } from 'node:crypto'
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_OWNER_SEND_KEY,
  hqJournalTitle,
  type HqSession
} from '../../shared/hq-journal'
import { HQ_SEND_TO_LEAD } from '../../shared/hq-lead-of'
import { hqAskedAgain, hqStillAsked } from './hq-current-report'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { HqCallerScope } from './hq-journal-rooms'
import type { HqThreads, HqThreadsDeps } from './hq-journal-threads'
import { hqLeadBatchSession } from './hq-lead-delivery'
import { hqLeadBatchPrompt, hqLeadUrgent } from './hq-lead-batch'
import { hqLeadPassedOnLine, hqLeadSuccessorOf } from './hq-lead-successor'
import { createHqPhoneSend, hqPhoneUnsentRows } from './hq-phone-send'
import {
  hqColdChat,
  hqNotTakenText,
  hqPickOnAddress,
  hqRefuseClosed,
  hqSendAddress,
  hqSendStamp,
  type HqSendLiveDeps,
  type HqSendOnClosed,
  deliverOrReopen,
  guardOwnerReplies,
  deliverySession
} from './hq-journal-send-live'

const SEND_SOURCE = 'chat-send'

export { HQ_JOURNAL_OFF } from './hq-journal-send-live'

/**
 * Custom build (hq-handoff-once, owner 27.11): the message surely did not reach any chat — no chat on the
 * thread, or a closed one Orca+ could not bring back. Only then may the dispatcher open a new chat for
 * the work instead; after any other failure the message may be in the chat already.
 */
export class HqNotDeliveredError extends Error {
  readonly notDelivered = true
}

export function isHqNotDelivered(error: unknown): boolean {
  return error instanceof HqNotDeliveredError
}

export function hqRoomOf(scope: HqCallerScope): string {
  return scope.kind === 'room' ? scope.room : HQ_JOURNAL_ALL_ROOMS
}

export { hqLeadBatchSession, hqDeliverLeadBatch, hqLeadBatchGiveUp } from './hq-lead-delivery'

export function createHqSend(
  deps: HqThreadsDeps,
  /** The thread a chat works on: its stored address, else one made from its project and name. */
  addressFor: (scope: HqCallerScope, sessionId: string) => string
): HqThreads['send'] {
  const isLead = (sessionId: string): boolean => {
    try {
      return deps.pulse.roleOf?.(sessionId) === 'lead'
    } catch (error) {
      // Why: a role that cannot be read must not stop a send; the message goes as before.
      console.warn('[hq-lead-batch] role lookup failed:', error)
      return false
    }
  }

  const isPinned = (sessionId: string): boolean => {
    try {
      return deps.pulse.isPinned?.(sessionId) === true
    } catch (error) {
      console.warn('[hq-chat-pin] pin lookup failed:', error)
      return false
    }
  }

  const liveDeps: HqSendLiveDeps = {
    getSession: (sessionId) => deps.pulse.getSession(sessionId),
    liveSessionOf: (id) => deliverySession(deps.pulse, id),
    openTabs: deps.openTabs
  }

  /** The chat `to` names: a thread's open chat (else its newest), or a session id (a chat with no
   *  thread yet too). */
  const locate = async (to: string) => {
    const byId = !to.includes('/')
    // Why: a chat in one long first turn has no address yet; its session id still reaches it.
    const known = byId ? deps.pulse.getSession(to) : null
    const placed = byId && !known?.address ? await deps.scope({ sessionId: to }) : null
    const target: Pick<HqSession, 'sessionId' | 'workspace' | 'project' | 'worktreeId'> | null =
      byId
        ? (known ?? {
            sessionId: to,
            workspace: placed ? hqRoomOf(placed) : HQ_JOURNAL_ALL_ROOMS,
            project: placed?.kind === 'room' ? placed.project : 'hq',
            worktreeId: placed?.worktreeId ?? null
          })
        : hqPickOnAddress(liveDeps, to, deps.pulse.listSessionsByAddress(to))
    if (!target) {
      throw new HqNotDeliveredError(
        `No chat works on ${to}; \`orca hq sessions --json\` lists the chats — send to its sessionId.`
      )
    }
    // Why: a Lead is named by its thread when it has one, as `orca hq reassign` wrote it.
    return { to, byId, known, placed, target, key: (byId ? known?.address : to) ?? to }
  }

  return guardOwnerReplies(deps, async (scope, message, validate) => {
    const onClosed = message.onClosed ?? 'revive'
    // Why (Codex 19.12, P1): an owner's go-ahead answers the chat that asked, not whoever took its work.
    const exact = message.exact === true
    if (exact && message.address.includes('/')) {
      throw new Error('An exact send needs a session id.')
    }
    const operationId = exact ? message.operationId : undefined
    if (message.phonePaired && !deps.phoneSend) {
      throw new Error('Sending from a phone is not available on this host.')
    }
    const phone =
      message.phonePaired && deps.phoneSend
        ? createHqPhoneSend(deps.phoneSend, message.phonePaired)
        : null
    const mayGo = phone
      ? () => {
          validate?.()
          phone.check()
        }
      : validate
    const asked = exact
      ? message.address.trim()
      : await hqSendAddress(message.address.trim(), scope.sessionId, deps.leadOf)
    let spot = await locate(asked)
    // Custom build (hq-lead-reassign): a chat moved to another Lead reaches that Lead when it writes
    // to one it had before — a brief or a plan read before the change still names the old one.
    const callerKey = scope.sessionId
      ? (deps.pulse.getSession(scope.sessionId)?.address ?? scope.sessionId)
      : null
    const between = { from: scope.sessionId, to: spot.target.sessionId }
    const movedTo =
      callerKey && !exact ? (deps.pulse.leadMoveOf?.(callerKey, spot.key, between) ?? null) : null
    if (movedTo) {
      spot = await locate(movedTo)
    }
    // Custom build (hq-lead-successor, R3a 29.11): a Lead whose plan now names another Lead passes on
    // what comes to it — a worker's report, a reply, a brief that still names the old address — to the
    // Lead now, so a handover does not depend on `orca hq reassign` or on the old Lead forwarding.
    // The owner typing from HQ+ goes where the owner aimed it: the old tab stays usable by hand.
    const ownerAimed = (scope.kind === 'overview' && !scope.sessionId) || exact
    const originalTarget = spot.target.sessionId
    const tookOver = ownerAimed
      ? null
      : ((await hqLeadSuccessorOf(deps, spot.target, scope.sessionId)) ??
        // Why again (Codex 22.12): the plan can name the Lead a chat was moved to by its chat after a handoff.
        (movedTo
          ? await hqLeadSuccessorOf(
              deps,
              { sessionId: deliverySession(deps.pulse, originalTarget) },
              scope.sessionId
            )
          : null))
    if (tookOver) {
      spot = await locate(tookOver.sessionId)
    }
    // Custom build (hq-handoff-parked, T7 25.11): a chat that handed off is parked — what is sent to it
    // goes to the chat that continues it, the end of its handoff chain. A brief, a plan or a Lead's
    // relay still names the old chat by its session id, and a closed one was even brought back for it.
    const live = exact ? spot.target.sessionId : deliverySession(deps.pulse, spot.target.sessionId)
    const successor =
      !exact &&
      live !== spot.target.sessionId &&
      live !== scope.sessionId &&
      spot.target.sessionId !== scope.sessionId
    if (successor) {
      spot = await locate(live)
    }
    const { to, byId, known, placed, target } = spot
    // Custom build (HX T1, owner 10.12): a report or a message to a Lead always arrives — a closed Lead
    // is brought back (its successor was already picked above), never refused for want of `--revive`.
    const toLead =
      message.address.trim().toLowerCase() === HQ_SEND_TO_LEAD ||
      tookOver !== null ||
      isLead(target.sessionId)
    const closedMode: HqSendOnClosed = toLead ? 'revive' : onClosed
    // Why: a session id Orca+ never saw gets «No open chat <id>» below, not a closed chat of a guessed project.
    if (!byId || known) {
      hqRefuseClosed(
        liveDeps,
        target,
        byId ? (known?.address ?? to) : to,
        closedMode,
        (text) => new HqNotDeliveredError(text)
      )
    }
    const address =
      (byId ? known?.address : to) ??
      addressFor(placed ?? { kind: 'overview', sessionId: to, worktreeId: null }, to)
    const quoted = message.replyTo ? deps.pulse.getEntry(message.replyTo) : null
    if (message.replyTo && !quoted) {
      throw new Error(`No journal entry ${message.replyTo}.`)
    }
    const from =
      (scope.sessionId ? deps.pulse.getSession(scope.sessionId)?.address : null) ??
      // Why: «HQ+» is the owner typing in HQ+; an HQ chat's agent sending is not the owner.
      (scope.kind === 'overview' ? (scope.sessionId ? 'HQ chat' : 'HQ+') : 'another chat')
    const fromRoom =
      scope.kind === 'room' && scope.room !== target.workspace ? ` (room ${scope.room})` : ''
    const head = quoted
      ? `Orca+ · a message from thread ${from}${fromRoom}, in reply to «${quoted.title}» (${hqSendStamp(quoted.at)}):`
      : `Orca+ · a message from thread ${from}${fromRoom}:`
    const passedOn = tookOver ? [hqLeadPassedOnLine(asked)] : []
    const prompt = [head, ...passedOn, '"""', message.text, '"""'].join('\n')
    // Custom build (hq-lead-batch): a Lead takes other chats' messages in one turn; the owner's
    // own message from HQ+ and an urgent report go at once, with what was held.
    // Custom build (hq-chat-pin): a pinned chat is never batched; anything held earlier goes on its timer.
    let batch =
      !validate &&
      !exact &&
      deps.leadBatch &&
      isLead(target.sessionId) &&
      !isPinned(target.sessionId)
        ? deps.leadBatch
        : null
    await batch?.ready
    // A reused address must never combine two different Leads' held messages.
    if (
      batch &&
      !batch.accepts(address, (held) => hqLeadBatchSession(deps.pulse, held) === target.sessionId)
    ) {
      batch = null
    }
    const ownerTyping = scope.kind === 'overview' && !scope.sessionId
    const hold =
      batch !== null &&
      // Why (T15): a held batch needs an open tab; sent now, it reopens a closed Lead.
      deps.openTabs?.()?.has(target.sessionId) !== false &&
      !ownerTyping &&
      // Why: held with other chats' messages, a phone's could not be taken out again.
      !phone &&
      scope.sessionId !== target.sessionId &&
      // Why folderGone (T38): sent now, it is refused and its sender knows at once.
      !(hqLeadUrgent(message.text) || batch.folderGone(target.sessionId))
    let reopened = false
    let held: { dueAt: number } | undefined
    let worktreeId = target.worktreeId ?? deps.sessionWorkspace(target.sessionId)
    // Custom build (hq-cold-handoff, L3): a quiet, full chat is not woken; a new chat from its report takes it.
    validate?.()
    const cold =
      batch || validate || exact
        ? null
        : await hqColdChat(deps, target.sessionId, prompt, scope.sessionId, phone?.deliver)
    const deliveredTo = cold ?? target.sessionId
    const sendId = operationId ?? randomUUID()
    let answered: string | null = null
    const unsent = (edited: string | null): void => {
      const to = { workspace: target.workspace, project: target.project, address }
      const question = answered ? deps.pulse.getEntry(answered) : null
      const at = deps.now()
      const key = `${sendId}:${randomUUID()}`
      deps.pulse.record([
        ...(question && hqStillAsked(deps.pulse, question)
          ? [hqAskedAgain(question, `chat-ask-again:${key}`, at)]
          : []),
        ...hqPhoneUnsentRows(
          { ...to, sessionId: deliveredTo },
          message.text,
          edited,
          quoted,
          key,
          at
        )
      ])
    }
    if (batch && hold) {
      held = batch.hold(address, target.sessionId, prompt, scope.sessionId)
    } else if (!cold) {
      // Why not with a phone's: taking its message back would take other chats' reports too.
      const prior = phone ? null : (batch?.take(address) ?? null)
      const outgoing = prior ? hqLeadBatchPrompt([...prior.prompts, prompt], prior.since) : prompt
      const sent = await deliverOrReopen(
        phone ? { ...deps, deliver: phone.deliver } : deps,
        target,
        outgoing,
        closedMode === 'revive',
        mayGo,
        operationId
      ).catch((error: unknown) => {
        if (prior) {
          batch?.restore(prior)
        }
        phone?.follow(unsent)
        throw error
      })
      reopened = sent.reopened
      worktreeId = sent.worktreeId
      if (sent.taken && prior) {
        batch?.delivered(prior)
      }
      if (!sent.taken) {
        if (prior) {
          batch?.restore(prior)
        }
        phone?.follow(unsent)
        throw new HqNotDeliveredError(
          byId && !known && !worktreeId
            ? `No open chat ${to}; \`orca hq sessions --json\` lists the chats.`
            : hqNotTakenText(address, closedMode)
        )
      }
    }
    if (byId && !known?.address) {
      // Why: the chat keeps this address; its first report and later messages find the same thread.
      deps.pulse.noteSessions([
        {
          sessionId: target.sessionId,
          address,
          agent: known?.agent ?? null,
          worktreeId,
          workspace: target.workspace,
          project: target.project,
          state: known?.state ?? 'working',
          contextPct: known?.contextPct ?? null,
          parentSessionId: known?.parentSessionId ?? null,
          taskRef: known?.taskRef ?? null,
          at: known?.lastActivityAt ?? deps.now()
        }
      ])
    }
    // Why: the owner's answer is the owner's move; left open, the question still counts as waiting.
    const ownerAnswers =
      quoted !== null &&
      scope.kind === 'overview' &&
      !scope.sessionId &&
      quoted.status === 'open' &&
      quoted.needs.startsWith('owner:') &&
      quoted.dedupeKey !== null
    const addressedLead = message.address.trim().toLowerCase() === HQ_SEND_TO_LEAD
    const parentHint = tookOver ? originalTarget : addressedLead ? 'current' : null
    const stamp = parentHint ? `lead:${encodeURIComponent(parentHint)}:` : ''
    const dedupeKey = scope.sessionId
      ? `chat-send:${scope.sessionId}:${stamp}${sendId}`
      : `${HQ_OWNER_SEND_KEY}${sendId}`
    deps.pulse.record([
      {
        workspace: target.workspace,
        kind: HQ_JOURNAL_KIND.chatMessage,
        at: deps.now(),
        project: target.project,
        address,
        sessionId: deliveredTo,
        personId: null,
        title: hqJournalTitle(`From ${from}: ${message.text}`),
        body: quoted ? `> ${quoted.title}\n\n${message.text}` : message.text,
        needs: `agent:${address}`,
        status: 'done',
        replyTo: quoted?.id ?? null,
        refKind: 'session',
        refId: deliveredTo,
        source: SEND_SOURCE,
        dedupeKey
      },
      ...(ownerAnswers ? [journalEntryAsInput(quoted, { status: 'done' })] : [])
    ])
    answered = ownerAnswers ? quoted.id : null
    // Custom build (hq-plus-chat-tree): a chat that hands another chat work is its parent in HQ+'s
    // «By work» tree, unless it already has one; the owner typing in HQ+ is no chat.
    if (!cold && scope.sessionId && scope.sessionId !== target.sessionId) {
      deps.pulse.linkChat?.({
        sessionId: target.sessionId,
        parentSessionId: scope.sessionId,
        via: 'send',
        at: deps.now()
      })
    }
    phone?.follow(unsent)
    const entry = deps.pulse.list({ dedupeKey, limit: 1 })[0]
    if (!entry) {
      throw new Error('The message was delivered but not recorded.')
    }
    const forwarded = cold
      ? { forwardedFrom: asked, coldHandoff: true as const }
      : successor
        ? { forwardedFrom: asked, handedOff: true as const }
        : movedTo || tookOver
          ? { forwardedFrom: asked }
          : {}
    return held
      ? { entry, sessionId: target.sessionId, reopened, heldUntil: held.dueAt, ...forwarded }
      : { entry, sessionId: deliveredTo, reopened, ...forwarded }
  })
}
