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
import { journalEntryAsInput } from './hq-journal-adapters'
import type { HqCallerScope } from './hq-journal-rooms'
import type { HqThreads, HqThreadsDeps } from './hq-journal-threads'
import { hqLeadBatchPrompt, hqLeadUrgent } from './hq-lead-batch'
import {
  HQ_RECIPIENT_TRIES,
  HqRecipientChangedError,
  hqContinuationOf,
  hqLeadPassedOnLine,
  hqPlanHeirOf,
  hqRecipientOf
} from './hq-lead-successor'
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

export { hqDeliverLeadBatch, hqLeadBatchGiveUp } from './hq-lead-delivery'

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

  const only = (sessionId: string | null | undefined): string => {
    if (!sessionId) {
      throw new Error('Two chats continue this one. Select the exact session.')
    }
    return sessionId
  }

  // What the owner writes to a chat stays with it and with the chat that continues it.
  const liveDepsFor = (byOwner: boolean): HqSendLiveDeps => ({
    getSession: (sessionId) => deps.pulse.getSession(sessionId),
    liveSessionOf: (id) =>
      byOwner ? deliverySession(deps.pulse, id) : only(hqContinuationOf(deps, id)),
    openTabs: deps.openTabs
  })

  /** The chat `to` names: a thread's open chat (else its newest), or a session id (a chat with no
   *  thread yet too). */
  const locate = async (to: string, liveDeps: HqSendLiveDeps, from: string | null) => {
    // Why: a chat that writes to its own address means the others on it.
    const on = to.includes('/') ? deps.pulse.listSessionsByAddress(to) : []
    const others = on.filter((session) => session.sessionId !== from)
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
        : hqPickOnAddress(liveDeps, to, others.length ? others : on)
    if (!target) {
      throw new HqNotDeliveredError(
        `No chat works on ${to}; \`orca hq sessions --json\` lists the chats — send to its sessionId.`
      )
    }
    return { to, byId, known, placed, target }
  }

  const sendOnce: Parameters<typeof guardOwnerReplies>[1] = async (scope, message, validate) => {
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
    const allowed = phone
      ? () => {
          validate?.()
          phone.check()
        }
      : validate
    const asked = exact
      ? message.address.trim()
      : await hqSendAddress(message.address.trim(), scope.sessionId, deps.leadOf)
    // The owner typing from HQ+ goes where the owner aimed it: the old tab stays usable by hand.
    const ownerAimed = (scope.kind === 'overview' && !scope.sessionId) || exact
    const liveDeps = liveDepsFor(ownerAimed)
    let spot = await locate(asked, liveDeps, scope.sessionId)
    // Custom build (hq-lead-reassign): a chat moved to another Lead reaches that Lead when it writes
    // to one it had before — a brief or a plan read before the change still names the old one.
    const callerKey = scope.sessionId
      ? (deps.pulse.getSession(scope.sessionId)?.address ?? scope.sessionId)
      : null
    const between = { from: scope.sessionId, to: spot.target.sessionId, lead: spot.to }
    const movedLead = (): string | null =>
      callerKey && !exact
        ? (deps.pulse.leadMoveOf?.(callerKey, between.lead, between) ?? null)
        : null
    const movedTo = movedLead()
    if (movedTo) {
      spot = await locate(movedTo, liveDeps, scope.sessionId)
    }
    // HL1 (31.12): from here one rule says who gets it (hq-lead-successor): a Lead that handed over passes on
    // what comes to it, and a chat that handed off is parked, its work going on in the next one.
    const originalTarget = spot.target.sessionId
    const planned = ownerAimed ? undefined : await hqPlanHeirOf(deps)
    const choose = (): { sessionId: string; tookOver: boolean } | null =>
      exact
        ? { sessionId: originalTarget, tookOver: false }
        : ownerAimed
          ? { sessionId: deliverySession(deps.pulse, originalTarget), tookOver: false }
          : hqRecipientOf(deps, originalTarget, scope.sessionId, planned)
    const chosen = choose()
    const recipient = only(chosen?.sessionId)
    const tookOver = chosen?.tookOver === true
    const successor = recipient !== originalTarget && !tookOver
    if (recipient !== originalTarget) {
      spot = await locate(recipient, liveDeps, scope.sessionId)
    }
    const mayGo = ownerAimed
      ? allowed
      : () => {
          allowed?.()
          if (movedLead() !== movedTo || choose()?.sessionId !== recipient) {
            throw new HqRecipientChangedError()
          }
        }
    const { to, byId, known, placed, target } = spot
    // Custom build (HX T1, owner 10.12): a report or a message to a Lead always arrives — a closed Lead
    // is brought back (its successor was already picked above), never refused for want of `--revive`.
    const toLead =
      message.address.trim().toLowerCase() === HQ_SEND_TO_LEAD ||
      tookOver ||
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
    // A reused address must never combine two Leads' held messages: one's can outlive the other's chat.
    if (
      batch &&
      !batch.accepts(
        address,
        (held) =>
          held.sessionId === target.sessionId &&
          hqRecipientOf(deps, held.sessionId, null, planned)?.sessionId === target.sessionId
      )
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
    const unsent = (edited: string | null): void => {
      const to = { workspace: target.workspace, project: target.project, address }
      deps.pulse.record(
        hqPhoneUnsentRows(
          { ...to, sessionId: deliveredTo },
          message.text,
          edited,
          quoted,
          `${sendId}:${randomUUID()}`,
          deps.now()
        )
      )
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
    // Why: the history keeps who wrote first; a message makes the sender no parent (TR1).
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
  }

  return guardOwnerReplies(deps, async (scope, message, validate) => {
    for (let tries = 1; ; tries += 1) {
      try {
        return await sendOnce(scope, message, validate)
      } catch (error) {
        if (!(error instanceof HqRecipientChangedError)) {
          throw error
        }
        if (tries >= HQ_RECIPIENT_TRIES) {
          throw new HqNotDeliveredError(
            `The work of ${message.address} is being handed over. Not sent. Send again in a moment.`
          )
        }
      }
    }
  })
}
