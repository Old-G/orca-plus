import { pickedWaitingOutcome } from './hq-incoming-legacy'
import type { PulseWaiting } from '../../shared/pulse-types'
import { coversScout } from '../../shared/hq-covered-slack'
import { withHqTakeEffort } from '../../shared/hq-triage'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { claimLegacyCreation } from './hq-legacy-created-task'
import { INBOX_GONE_ACTION } from '../orca-plus/pulse/pulse-inbox'
import type { IpcMainInvokeEvent } from 'electron'
import { isFullTrustUIRendererMainFrame } from '../ipc/ui'
import { mainWindowWebContents } from '../window/app-window-registry'
import { HQ_INTAKE_KIND, readHqIntake, type HqIntakeSelection } from '../../shared/hq-slack-intake'
import {
  HQ_SLACK_REQUEST_BELL_KIND,
  readHqSlackRequestRef
} from '../../shared/hq-slack-request-bell'
import { HQ_WAITING_REPLY_KIND, readHqWaitingReplyRef } from '../../shared/hq-waiting-reply-bell'
import { isRepoOnCatalogHost } from '../../shared/execution-host/execution-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import {
  deliverWaitingReply,
  submitNativeTurn,
  waitingReplyDelivery
} from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { legacyTurn, pendingLegacyStart } from './hq-legacy-turn'
import { holdRequest, holdWaiting, protectIncoming, legacyGeneration } from './hq-incoming-hold'
import { incomingSnapshot } from '../orca-plus/pulse/pulse-incoming-reviews'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { nativeStamp } from './hq-incoming-scope'
import { routerRepo } from './hq-router-scope'

type LegacyCheck = (() => boolean) & {
  waiting?: PulseWaiting
  scoutTake?: boolean
  key?: string
}

const gone = { ok: false, reason: 'gone' } as const
const closed = { ok: false, reason: 'chat-closed' } as const
const rejected = { status: 'rejected' } as const

export function primaryLegacySender(event: IpcMainInvokeEvent, selected: LegacyCheck): LegacyCheck {
  const frame = event.senderFrame
  return Object.assign(
    () =>
      mainWindowWebContents() === event.sender &&
      isFullTrustUIRendererMainFrame(event) &&
      frame === event.sender.mainFrame &&
      selected(),
    selected
  )
}

/** The legacy picker's exact open card. Current route admissions still own routed intake. */
export function legacyChoice(
  runtime: OrcaRuntimeService,
  chosen: HqIntakeSelection,
  starting = false
): LegacyCheck | null {
  if (typeof chosen.id !== 'string' || typeof chosen.refId !== 'string') {
    return null
  }
  const read = () => runtime.pulseIntake().reviews.item(chosen.id)
  const item = read()
  if (!item || item.refId !== chosen.refId) {
    return null
  }
  const waiting = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  const direct = item.kind === HQ_SLACK_REQUEST_BELL_KIND ? readHqSlackRequestRef(item.refId) : null
  if (
    chosen.scoutId !== undefined &&
    (!starting ||
      typeof chosen.scoutId !== 'string' ||
      (direct?.id !== chosen.scoutId && !coversScout(item, chosen.scoutId)))
  ) {
    return () => false
  }
  const request = direct ?? (chosen.scoutId ? { id: chosen.scoutId } : null)
  const intake = item.kind === HQ_INTAKE_KIND ? readHqIntake(item.refId) : null
  if (!waiting && !request && intake?.channel !== 'gitlab') {
    return null
  }
  const created =
    !!request &&
    starting &&
    !!chosen.createdTaskId &&
    claimLegacyCreation(request.id, chosen.createdTaskId)
  const open = (row: NonNullable<typeof item>) =>
    row.doneAt === null || (created && row.doneAction === INBOX_GONE_ACTION)
  if ((chosen.createdTaskId && !created) || !open(item)) {
    return () => false
  }
  const original = incomingSnapshot(item)
  const generation = legacyGeneration()
  const liveWaiting = () =>
    runtime.pulseListWaitings({ status: 'open' }).find((row) => row.id === waiting?.waitingId)
  const pinned = waiting ? liveWaiting() : undefined
  const available = () => {
    const current = read()
    if (
      legacyGeneration() !== generation ||
      !current ||
      !open(current) ||
      current.refId !== chosen.refId ||
      incomingSnapshot(current) !== original ||
      protectIncoming(current)
    ) {
      return false
    }
    if (waiting) {
      const active = liveWaiting()
      return (
        !!active &&
        !!pinned &&
        active.repliedAt === pinned.repliedAt &&
        active.replyDeliveredAt === null &&
        (!request || !holdRequest(request.id)) &&
        active.replyTs === waiting.replyTs &&
        active.reply === waiting.reply &&
        active.agentSessionId === waiting.sessionId &&
        active.title === waiting.question &&
        !holdWaiting(active)
      )
    }
    return !request || !holdRequest(request.id)
  }
  return Object.assign(available, {
    key: `${chosen.id}\0${chosen.refId}`,
    ...(!request && pinned ? { waiting: pinned } : {}),
    ...(request && chosen.scoutTake === true ? { scoutTake: true } : {})
  })
}

export async function deliverLegacyRoute(sessionId: string, prompt: string, current: LegacyCheck) {
  let blocked = false
  const generation = legacyGeneration()
  const validate = () => {
    if (generation !== legacyGeneration() || !current()) {
      blocked = true
      throw new Error('Reopen this message in Board Approve.')
    }
  }
  if (!current()) {
    return gone
  }
  if (current.waiting) {
    // Share the legacy receipt with Pass and Board even if the picker switches modes before Skip.
    const pending = { ok: false, reason: 'no-chat', intakeStatus: 'pending' } as const
    try {
      const receipt = await deliverWaitingReply(
        { ...current.waiting, agentSessionId: sessionId },
        prompt,
        () => generation === legacyGeneration() && current()
      )
      if (receipt === false) {
        return current() ? closed : gone
      }
      if (!receipt) {
        return current() ? pending : gone
      }
      const destination = receipt === true ? sessionId : receipt.sessionId
      const state = await pickedWaitingOutcome(current.waiting, destination)
      if (state === 'withdrawn') {
        return { ok: false, reason: 'no-chat', intakeStatus: 'rejected' } as const
      }
      if (state !== 'accepted' || !current()) {
        return pending
      }
      return receipt === true
        ? ({ ok: true } as const)
        : ({ ok: true, deliveredTo: destination } as const)
    } catch {
      return pending
    }
  }
  const turn = legacyTurn(sessionId, prompt)
  try {
    const outcome = await submitNativeTurn(
      sessionId,
      prompt,
      'hq-slack-intake',
      turn.operationId,
      validate
    )
    if (blocked) {
      return gone
    }
    if (!outcome || outcome.kind === 'refused') {
      return current() ? closed : gone
    }
    const state = await turn.settle(outcome)
    // A turn the provider refused was not delivered; one still queued or pending is not taken either.
    // Both keep the card open, and a retry of the pending one replays its operation id.
    if (state === 'accepted') {
      return { ok: true } as const
    }
    return {
      ok: false,
      reason: 'no-chat',
      intakeStatus: state === 'rejected' ? 'rejected' : 'pending'
    } as const
  } catch (error) {
    if (blocked) {
      return gone
    }
    throw error
  }
}

/** A legacy source must not be embedded in an unattended launch that submits after readiness. */
export async function startLegacyRoute(
  runtime: OrcaRuntimeService,
  store: Store,
  worktreeId: string,
  prompt: string,
  current: LegacyCheck
) {
  const location = () => {
    const key = parseWorkspaceKey(worktreeId)
    if (key?.type === 'folder') {
      try {
        const folder = runtime.parts.catalog.resolveManagedFolderWorkspace(worktreeId)
        return folder?.hostId === 'local' &&
          !folder.connectionId &&
          folder.workspace.id === key.folderWorkspaceId
          ? JSON.stringify([
              folder.workspace.id,
              folder.workspace.folderPath,
              folder.workspace.projectGroupId
            ])
          : null
      } catch {
        return null
      }
    }
    const id = routerRepo(worktreeId)
    const repo = id ? store.getRepo(id) : null
    return repo && isRepoOnCatalogHost(repo) ? JSON.stringify([repo.id, repo.path]) : null
  }
  const expected = location()
  if (!expected) {
    return { status: 'remote' } as const
  }
  const valid = () => current() && location() === expected
  if (!valid()) {
    return null
  }
  if (current.waiting) {
    const previous = await waitingReplyDelivery.receipt(current.waiting)
    if (!valid() || previous === null) {
      return null
    }
    if (previous) {
      const state = await pickedWaitingOutcome(current.waiting, previous.sessionId).catch(
        () => 'unknown'
      )
      if (state === 'accepted' && valid()) {
        return { sessionId: previous.sessionId, recovered: true }
      }
      return state === 'withdrawn' ? rejected : ({ status: 'pending' } as const)
    }
  }
  const picked = current.scoutTake
    ? withHqTakeEffort(store.getSettings().nativeChatSessionOptions).claude
    : null
  const model = picked?.model?.trim()
  const take =
    model && /^[a-z0-9][a-z0-9.:/_-]{0,150}(?:\[1m\])?$/i.test(model)
      ? { model, effort: 'high' as const }
      : undefined
  // Why (Codex 20.12 P1): a first turn still pending is reconciled in its own chat, never sent to a second one.
  const resumed = pendingLegacyStart.get(current.key)
  const chatWorktree = resumed?.worktreeId ?? worktreeId
  const start = resumed
    ? ({ ok: true, ...resumed } as const)
    : await launchHqBackgroundChat(
        runtime,
        { kind: 'existing', worktreeId },
        { role: 'worker', ...(take ? { take } : {}) }
      )
  if (!start.ok) {
    return rejected
  }
  const { sessionId, tabId } = start
  const discardEmpty = async () => {
    await closeUnusedRouterChat(runtime, store, start.worktreeId, sessionId, tabId).catch(
      () => undefined
    )
    return null
  }
  if (
    start.worktreeId !== chatWorktree ||
    !valid() ||
    !(await limitHqChatToAuto(sessionId, 'hq-slack-intake')) ||
    !valid()
  ) {
    return discardEmpty()
  }
  const stamp = nativeStamp(sessionId, chatWorktree, true)
  const check = Object.assign(
    () => !!stamp && valid() && nativeStamp(sessionId, chatWorktree, true) === stamp,
    current
  )
  // Why (Codex 20.12 P1): the earlier draft is settled first; an edited one goes out only after it was taken.
  let sent = resumed?.prompt ?? prompt
  let result = await deliverLegacyRoute(sessionId, sent, check)
  if (result.ok && sent !== prompt) {
    sent = prompt
    result = await deliverLegacyRoute(sessionId, sent, check)
  }
  pendingLegacyStart.set(
    current.key,
    !result.ok && 'intakeStatus' in result && result.intakeStatus === 'pending'
      ? { worktreeId: chatWorktree, sessionId, tabId, prompt: sent }
      : null
  )
  if (!result.ok) {
    if ('intakeStatus' in result) {
      return { status: result.intakeStatus }
    }
    return discardEmpty()
  }
  if ('deliveredTo' in result && result.deliveredTo && result.deliveredTo !== sessionId) {
    await discardEmpty()
    return { sessionId: result.deliveredTo, recovered: true }
  }
  return { sessionId, tabId }
}
