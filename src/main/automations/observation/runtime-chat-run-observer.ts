import {
  automationRunResultNotRecorded,
  resolveChatAutomationRun,
  withProviderDetail
} from './automation-chat-run-observation'

import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredSendEvidenceChanged } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { readAutomationRunReceipt } from '../launch/automation-run-receipt'
import { automationRunOperationId } from '../launch/automation-run-operation'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { createAutomationChatRunNoticeWatcher } from './automation-chat-run-notice-watcher'
import { RunWatchDeadline } from './automation-run-approval-hold'
import { ownerNoticeDatabaseLoading, runtimeNoticeDeps } from './automation-run-owner-notice'

/** A run past its limit at startup is judged only once its turn has been read. */
const FIRST_READ_GRACE_MS = 60_000

export type ObserveAutomationChatRunOptions = {
  automation?: Automation
  quietMs?: number
}

/** The run's prompt message id: run-derived for self-sent runs, or from its accepted chat receipt. */
export function resolveAutomationChatRunMessageId(
  store: Parameters<typeof readAutomationRunReceipt>[0] | undefined,
  run: Pick<AutomationRun, 'id' | 'createdAt' | 'chatSessionId'>,
  sentByRun: boolean
): string | null {
  if (sentByRun) {
    return automationRunOperationId(run, 'run-message')
  }
  const receipt = store ? readAutomationRunReceipt(store, run) : null
  return receipt?.kind === 'chat' && receipt.sessionId === run.chatSessionId && receipt.accepted
    ? receipt.messageId
    : null
}

/** `sentByRun`: the run sent its prompt into an existing or new chat itself, under its run-derived
 *  message id, rather than through a launch that leaves a receipt. */
export async function observeAutomationChatRun(
  runtime: OrcaRuntimeService,
  run: AutomationRun,
  signal: AbortSignal,
  sentByRun = false,
  options?: ObserveAutomationChatRunOptions
): Promise<AutomationRunCompletionObservation> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || !run.chatSessionId) {
    throw new Error('Chat session unavailable')
  }
  const store = await runtime.parts.host.openAgentSessionRecordStore()
  const agent =
    tuiAgentDisplayName(store.getConversation(run.chatSessionId)?.provider ?? 'Agent') ?? 'Agent'
  const messageId = resolveAutomationChatRunMessageId(store, run, sentByRun)
  if (!messageId) {
    return {
      status: 'dispatch_failed',
      ...automationRunFailure('agentCouldNotConfirmPromptOpenChat', { agent })
    }
  }
  const sessionId = run.chatSessionId
  const automation =
    options?.automation ??
    runtime.parts.host
      .requireStore()
      .listAutomations()
      .find((entry) => entry.id === run.automationId)
  await ownerNoticeDatabaseLoading(run, automation, runtime.parts.bots.records.list())
  return new Promise((resolve, reject) => {
    let release: (() => void) | undefined
    let stopTurnEnds: (() => void) | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    let settled = false
    let reading = false
    let dirty = false
    let epoch = ''
    let submissionId = messageId
    let turnItemId: string | null = null
    const noticeWatcher = createAutomationChatRunNoticeWatcher({
      run,
      sessionId,
      automation,
      bots: runtime.parts.bots.records.list(),
      host,
      deps: runtimeNoticeDeps(runtime),
      getTurnItemId: () => turnItemId,
      quietMs: options?.quietMs
    })
    const finish = (result?: AutomationRunCompletionObservation, error?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      noticeWatcher?.dispose()
      clearTimeout(deadline)
      signal.removeEventListener('abort', abort)
      release?.()
      stopTurnEnds?.()
      if (error) {
        reject(error)
      } else {
        resolve(result!)
      }
    }
    const abort = (): void => finish(undefined, new Error('request_aborted'))
    const watchLimit = new RunWatchDeadline(run.dispatchedAt ?? run.createdAt, runtime, run)
    // A run queued behind another turn has no card of its own.
    watchLimit.cardsSince = Infinity
    const armDeadline = (minDelayMs = 1): void => {
      deadline = setTimeout(
        () => {
          if (watchLimit.expired()) {
            finish({
              status: 'dispatch_failed',
              ...automationRunFailure('agentNoResultWithin6h', { agent })
            })
          } else {
            armDeadline()
          }
        },
        Math.max(minDelayMs, watchLimit.nextCheckAt - Date.now())
      )
    }
    armDeadline(FIRST_READ_GRACE_MS)
    const read = async (): Promise<void> => {
      if (settled) {
        return
      }
      if (reading) {
        return
      }
      reading = true
      try {
        do {
          dirty = false
          const current = () => !settled && !dirty
          const snapshot = await host.reads.automationRun(sessionId, messageId, [submissionId])
          if (!current()) {
            continue
          }
          const queued = await host.reads.queuedSendAnswer(sessionId, messageId)
          if (!current()) {
            continue
          }
          const { submission, turnItem, observation } = resolveChatAutomationRun(
            snapshot,
            messageId,
            agent,
            queued
          )
          // The snapshot was read without this handed-over message's id, so it may lack its turn.
          if (submission && submission.clientMessageId !== submissionId) {
            submissionId = submission.clientMessageId
            dirty = true
            continue
          }
          // A dispatched run's prompt was already taken, so a chat without it holds a run sent before
          // prompts had derived ids. Decide only once the chat is idle, so a running turn can finish.
          if (sentByRun && !submission && !queued) {
            const work = await host.currentWork(sessionId)
            if (!current()) {
              continue
            }
            if (!work || (!work.working() && !work.hasActionablePrompt())) {
              finish({ status: 'dispatch_failed', ...automationRunResultNotRecorded(agent) })
              return
            }
            continue
          }
          if (submission) {
            const prevTurnItemId = turnItemId
            turnItemId = turnItem?.itemId ?? null
            watchLimit.cardsSince = turnItem?.observedAt ?? Infinity
            if (!observation && turnItemId && turnItemId !== prevTurnItemId) {
              noticeWatcher?.onTurnChanged()
            }
          }
          if (observation) {
            finish(await withProviderDetail(observation, turnItem, host, sessionId))
            return
          }
        } while (dirty && !settled)
      } catch (error) {
        if (!dirty) {
          finish(undefined, error)
        }
      } finally {
        reading = false
        if (dirty && !settled) {
          queueMicrotask(() => void read())
        }
      }
    }
    const reread = (): void => {
      dirty = true
      queueMicrotask(() => void read())
    }
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {
      abort()
      return
    }
    // A chat's turn end is when an unmatched run's chat goes idle.
    stopTurnEnds = sentByRun
      ? host.subscribeTurnCompletions({
          id: `automation-run:${run.id}`,
          emit: (event) => {
            if (event.type === 'completion' && event.completion.sessionId === sessionId) {
              reread()
            }
          }
        })
      : undefined
    release = host.observeConversationPublications(sessionId, {
      next: (hint) => {
        if (settled) {
          return
        }
        if (hint.kind === 'end') {
          finish(undefined, new Error('Chat session host stopped'))
          return
        }
        // Decided as each change arrives, so one that lands during a read always leads to another.
        const changed = structuredSendEvidenceChanged(hint, epoch)
        epoch = hint.cursor?.epoch ?? ''
        if (changed) {
          reread()
        }
        noticeWatcher?.onPublication(hint.kind, hint.commit?.publication)
      },
      error: (error) => finish(undefined, error)
    })
    if (settled) {
      release()
    }
  })
}
