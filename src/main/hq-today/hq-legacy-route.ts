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
import { deliverToNativeChat } from '../orca-plus/waiting-replies/deliver-waiting-reply'
import { holdRequest, holdWaiting, protectIncoming, legacyGeneration } from './hq-incoming-hold'
import { incomingSnapshot } from '../orca-plus/pulse/pulse-incoming-reviews'
import { launchHqBackgroundChat, limitHqChatToAuto } from './hq-background-chat'
import { closeUnusedRouterChat } from './hq-router-unused-chat'
import { nativeStamp } from './hq-incoming-scope'
import { routerRepo } from './hq-router-scope'

const gone = { ok: false, reason: 'gone' } as const
const closed = { ok: false, reason: 'chat-closed' } as const
const rejected = { status: 'rejected' } as const

export function primaryLegacySender(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame
  return () =>
    mainWindowWebContents() === event.sender &&
    isFullTrustUIRendererMainFrame(event) &&
    frame === event.sender.mainFrame
}

/** The legacy picker's exact open card. Current route admissions still own routed intake. */
export function legacyChoice(
  runtime: OrcaRuntimeService,
  chosen: HqIntakeSelection,
  starting = false
) {
  if (typeof chosen.id !== 'string' || typeof chosen.refId !== 'string') {
    return null
  }
  const read = () => runtime.pulseIntake().reviews.item(chosen.id)
  const item = read()
  if (!item || item.refId !== chosen.refId) {
    return null
  }
  const waiting = item.kind === HQ_WAITING_REPLY_KIND ? readHqWaitingReplyRef(item.refId) : null
  const request =
    item.kind === HQ_SLACK_REQUEST_BELL_KIND ? readHqSlackRequestRef(item.refId) : null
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
  return () => {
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
      const active = runtime
        .pulseListWaitings({ status: 'open' })
        .find((row) => row.id === waiting.waitingId)
      return (
        !!active &&
        active.replyDeliveredAt === null &&
        active.replyTs === waiting.replyTs &&
        active.reply === waiting.reply &&
        active.agentSessionId === waiting.sessionId &&
        active.title === waiting.question &&
        !holdWaiting(active)
      )
    }
    return !request || !holdRequest(request.id)
  }
}

export async function deliverLegacyRoute(
  sessionId: string,
  prompt: string,
  current: () => boolean
) {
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
  try {
    const delivered = await deliverToNativeChat(
      sessionId,
      prompt,
      'hq-slack-intake',
      undefined,
      validate
    )
    if (blocked) {
      return gone
    }
    return delivered ? ({ ok: true } as const) : current() ? closed : gone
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
  current: () => boolean
) {
  const id = routerRepo(worktreeId)
  const repo = id ? store.getRepo(id) : null
  if (!repo || !isRepoOnCatalogHost(repo)) {
    return { status: 'remote' } as const
  }
  const valid = () => {
    const live = store.getRepo(repo.id)
    return current() && !!live && isRepoOnCatalogHost(live) && live.path === repo.path
  }
  if (!valid()) {
    return null
  }
  const start = await launchHqBackgroundChat(
    runtime,
    { kind: 'existing', worktreeId },
    { role: 'worker' }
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
    start.worktreeId !== worktreeId ||
    !valid() ||
    !(await limitHqChatToAuto(sessionId, 'hq-slack-intake')) ||
    !valid()
  ) {
    return discardEmpty()
  }
  const stamp = nativeStamp(sessionId, worktreeId, true)
  const result = await deliverLegacyRoute(
    sessionId,
    prompt,
    () => !!stamp && valid() && nativeStamp(sessionId, worktreeId, true) === stamp
  )
  if (!result.ok) {
    return discardEmpty()
  }
  return { sessionId, tabId }
}
