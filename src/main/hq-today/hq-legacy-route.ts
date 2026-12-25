import { pickedWaitingOutcome } from './hq-incoming-legacy'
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
import { hqPassableWaitings } from './hq-held-answers'
import { isRepoOnCatalogHost } from '../../shared/execution-host/execution-host'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { waitingReplyDelivery } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { holdingRows, legacyChatOpen, pendingLegacyStart } from './hq-legacy-turn'
import {
  deliverLegacyRoute,
  settleEarlierTurn,
  settleSharedTurns,
  type LegacyCheck
} from './hq-legacy-send'
import { holdRequest, holdWaiting, protectIncoming, legacyGeneration } from './hq-incoming-hold'

export { deliverLegacyRoute, holdingRows, settleSharedTurns, type LegacyCheck }
import { incomingSnapshot } from '../orca-plus/pulse/pulse-incoming-reviews'
import { hqIntakeLaunchMark } from './hq-intake-light-launch'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { nativeStamp } from './hq-incoming-scope'
import { routerRepo } from './hq-router-scope'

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
  const liveWaiting = () => hqPassableWaitings(runtime).find((row) => row.id === waiting?.waitingId)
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
    ...(intake?.channel === 'gitlab' ? { rows: [{ id: chosen.id, refId: chosen.refId }] } : {}),
    ...(!request && pinned ? { waiting: pinned } : {}),
    ...(request && chosen.scoutTake === true ? { scoutTake: true } : {})
  })
}

/** The same for a card OGE's view folded: every row it showed must still be one the owner may send. */
export function legacyFold(
  runtime: OrcaRuntimeService,
  chosen: HqIntakeSelection,
  members: readonly { id: string; refId: string | null }[],
  starting = false
): LegacyCheck | null {
  if (members.length < 2 || readHqIntake(chosen.refId)?.channel !== 'gitlab') {
    return null
  }
  const checks = members.map(({ id, refId }) => legacyChoice(runtime, { id, refId }, starting))
  return Object.assign(() => checks.every((check) => check?.() === true), {
    key: `${chosen.id}\0${chosen.refId}`,
    rows: members,
    took: { rows: members }
  })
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
      return state === 'withdrawn'
        ? rejected
        : ({ status: 'pending', waitingFor: previous.sessionId } as const)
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
  const earlier = pendingLegacyStart.get(current.key)
  let resumed = earlier?.worktreeId === worktreeId ? earlier : undefined
  // Why (owner 21.12): a closed chat of the same project cannot take its pending turn; settle it like any other.
  if (resumed && !legacyChatOpen(resumed.sessionId)) {
    resumed = undefined
  }
  if (earlier && !resumed) {
    // Why (Codex 21.12 P1): another project or an existing chat holds the pending turn; it settles there.
    const state = await settleEarlierTurn(current)
    if (state === 'gone' || !valid()) {
      return null
    }
    if (state === 'pending') {
      return { status: 'pending', waitingFor: earlier.sessionId } as const
    }
    if (state === 'accepted') {
      return { sessionId: earlier.sessionId, recovered: true }
    }
  }
  const chatWorktree = worktreeId
  const start = resumed
    ? ({ ok: true, ...resumed, worktreeId } as const)
    : await launchHqBackgroundChat(
        runtime,
        { kind: 'existing', worktreeId },
        {
          role: 'worker',
          ...(take ? { take } : {}),
          intakeMark: hqIntakeLaunchMark(store, worktreeId)
        }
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
  const result = await deliverLegacyRoute(sessionId, prompt, check, {
    worktreeId: chatWorktree,
    tabId
  })
  if (!result.ok) {
    if ('intakeStatus' in result) {
      return 'waitingFor' in result
        ? { status: result.intakeStatus, waitingFor: result.waitingFor }
        : { status: result.intakeStatus }
    }
    return discardEmpty()
  }
  if ('deliveredTo' in result && result.deliveredTo && result.deliveredTo !== sessionId) {
    await discardEmpty()
    return { sessionId: result.deliveredTo, recovered: true }
  }
  return { sessionId, tabId }
}
