import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { createHqParentReports, type RelayDeps } from './hq-parent-reports'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'

const callerKey = (sessionId: string) => `trusted-local:hq-worker-report:${sessionId}`

const SETTLE_MS = 4_000
const RETRY_MS = 30_000

export function registerHqParentReports(deps: Omit<RelayDeps, 'deliver' | 'busy' | 'now'>) {
  const relay = createHqParentReports({
    ...deps,
    now: Date.now,
    busy: (child) => {
      const status = getStructuredAgentSessionHost()?.readStatusSummary(child)?.status
      return status === 'working'
    },
    receipt: async (operationId) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return null
      }
      const read = await host.deps.store.readCommandReceipt({ kind: 'global' }, operationId)
      if (read.verdict === 'absent') {
        return null
      }
      if (
        read.verdict !== 'readable' ||
        read.receipt.status !== 'accepted' ||
        read.receipt.method !== 'agentSession.send' ||
        read.receipt.callerKey !== callerKey(read.receipt.sessionId)
      ) {
        throw new Error('Cannot verify the previous report admission.')
      }
      const { sessionId, acceptedAt, result } = read.receipt
      return {
        sessionId,
        at: acceptedAt,
        kind: result.kind === 'queued-draft' ? 'queued' : 'journaled'
      }
    },
    deliver: async (sessionId, prompt, operationId, validate) => {
      const host = getStructuredAgentSessionHost()
      const fence = host?.deps.store.getRecord(sessionId)?.lease.runtimeFence
      if (!host || !fence || !host.isSessionTabVisible(sessionId)) {
        return false
      }
      const check = () => {
        validate()
        if (!host.isSessionTabVisible(sessionId)) {
          throw new Error('The supervising chat is closed.')
        }
      }
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host,
        sessionId,
        callerKey: callerKey(sessionId),
        admissionOnly: true,
        turn: {
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: prompt }] },
          operationId,
          expectedRuntimeFence: fence,
          delivery: 'queue',
          beforeRun: check,
          admitting: check
        }
      })
      if (outcome.kind === 'refused') {
        return false
      }
      return { sessionId, at: Date.now(), kind: outcome.kind === 'queued' ? 'queued' : 'journaled' }
    }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let retrying = false
  function schedule(retry = false) {
    if (timer && (!retrying || retry)) {
      return
    }
    if (timer) {
      clearTimeout(timer)
    }
    retrying = retry
    timer = setTimeout(
      () => {
        timer = undefined
        void relay
          .flush()
          .then(() => {
            if (relay.pending()) {
              schedule(true)
            }
          })
          .catch(() => {
            console.warn('[hq-worker-report] delivery failed, will retry')
            schedule(true)
          })
      },
      retry ? RETRY_MS : SETTLE_MS
    )
    timer.unref?.()
  }
  const started = Date.now()
  let since = started
  function observe(entry: HqJournalEntry) {
    try {
      if (relay.observe(entry)) {
        schedule()
      }
    } catch {
      console.warn('[hq-worker-report] could not queue the journal report')
    }
  }
  // Only a new terminal report can create a delivery. Restart resumes durable jobs, never old conversations.
  function synced() {
    if (!deps.enabled()) {
      return
    }
    const now = Date.now()
    try {
      let afterEntry: string | undefined
      do {
        const rows = deps.pulse.list({
          kind: HQ_JOURNAL_KIND.chatReport,
          since,
          oldestFirst: true,
          afterEntry,
          limit: 250
        })
        for (const entry of rows) {
          if (entry.source === 'chat-finished' || entry.source === HQ_JOURNAL_REPORT_SOURCE) {
            observe(entry)
          }
        }
        afterEntry = rows.length === 250 ? rows.at(-1)?.id : undefined
      } while (afterEntry)
      since = Math.max(started, now - 60_000)
      if (!timer && relay.pending()) {
        schedule()
      }
    } catch {
      console.warn('[hq-worker-report] could not read new reports')
    }
  }
  return { observe, synced }
}
