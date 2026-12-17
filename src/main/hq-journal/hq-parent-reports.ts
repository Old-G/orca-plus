import { createHash } from 'node:crypto'
import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { HqThreadsDeps } from './hq-journal-threads'
import { coversReport, notification, statusOf } from './hq-report-notice'
import { SUCCESSOR_GRACE, closedSince, reportRoute, sameHostPath } from './hq-report-route'

const PENDING = 'chat.report-delivery'
const SOURCE = 'worker-report'
const DAY = 24 * 60 * 60_000
const BATCH = 64

export type NativeReceipt = { sessionId: string; at: number; kind: 'queued' | 'journaled' }
export type RelayDeps = Pick<HqThreadsDeps, 'pulse' | 'scope' | 'enabled' | 'now' | 'openTabs'> & {
  parent: (child: string) => { sessionId: string; at: number } | null
  successor?: (parent: string) => string | null
  sameHost?: (a: string, b: string) => boolean
  busy: (child: string) => boolean
  receipt?: (operationId: string) => Promise<NativeReceipt | null>
  deliver: (
    to: string,
    prompt: string,
    operationId: string,
    validate: () => void
  ) => Promise<boolean | NativeReceipt>
}

export function createHqParentReports(deps: RelayDeps) {
  const { pulse } = deps
  function observe(entry: HqJournalEntry): boolean {
    const child = entry.sessionId
    if (
      !deps.enabled() ||
      !child ||
      entry.kind !== HQ_JOURNAL_KIND.chatReport ||
      (entry.source !== HQ_JOURNAL_REPORT_SOURCE && entry.source !== 'chat-finished') ||
      entry.status === 'dropped' ||
      (entry.needs.startsWith('owner:') && entry.status !== 'open')
    ) {
      return false
    }
    const key = `${SOURCE}:${entry.id}`
    if (pulse.list({ dedupeKey: key, limit: 1 }).length) {
      return false
    }
    const parent = deps.parent(child)
    if (!parent || parent.at > entry.at || parent.sessionId === child) {
      return false
    }
    return (
      pulse.record([
        journalEntryAsInput(entry, {
          at: entry.at,
          kind: PENDING,
          title: 'Report awaiting its supervising chat',
          status: 'open',
          needs: 'nobody',
          personId: null,
          refKind: 'session',
          refId: parent.sessionId,
          replyTo: entry.id,
          source: SOURCE,
          dedupeKey: key
        })
      ]).added > 0
    )
  }

  function recover(job: HqJournalEntry, report: HqJournalEntry, reason: string) {
    const asking = report.needs.startsWith('owner:') && report.status === 'open'
    pulse.record([
      journalEntryAsInput(job, { status: 'dropped' }),
      journalEntryAsInput(job, {
        at: deps.now(),
        kind: asking ? PENDING : HQ_JOURNAL_KIND.chatReport,
        title: `Check report delivery · ${reason}. Review the supervising chat.`,
        body: report.body ?? report.title,
        status: asking ? 'done' : 'open',
        needs: asking ? 'nobody' : 'owner:decide',
        refId: job.sessionId,
        source: 'worker-report-recovery',
        dedupeKey: `${SOURCE}:recovery:${report.id}`
      })
    ])
  }

  function accepted(job: HqJournalEntry, report: HqJournalEntry, receipt: NativeReceipt) {
    const receiver = pulse.getSession(receipt.sessionId)
    if (!receiver) {
      return
    }
    pulse.record([
      journalEntryAsInput(job, { status: 'done' }),
      journalEntryAsInput(job, {
        workspace: receiver.workspace,
        project: receiver.project,
        address: receiver.address,
        sessionId: receipt.sessionId,
        kind: HQ_JOURNAL_KIND.chatMessage,
        at: receipt.at,
        title: `${statusOf(report)} · ${receipt.kind} · ${report.address ?? job.sessionId}`,
        refId: job.sessionId,
        status: 'done',
        dedupeKey: `${SOURCE}:accepted:${report.id}`
      })
    ])
  }

  async function offer(job: HqJournalEntry) {
    const child = job.sessionId
    const original = job.refId
    const report = job.replyTo ? pulse.getEntry(job.replyTo) : null
    const drop = () => pulse.record([journalEntryAsInput(job, { status: 'dropped' })])
    if (!original || !child || !report || report.sessionId !== child) {
      drop()
      return
    }
    const operationId = `${String(job.at).padStart(13, '0')}-${createHash('sha256')
      .update(job.id)
      .digest('hex')
      .slice(0, 32)}`
    // A host can commit before Pulse records the acceptance, including across a Lead change.
    let prior: NativeReceipt | null | undefined
    try {
      prior = await deps.receipt?.(operationId)
    } catch (error) {
      if (deps.now() - job.at < DAY) {
        throw error
      }
      recover(job, report, 'check the delivery receipt')
      return
    }
    if (prior) {
      accepted(job, report, prior)
      return
    }
    const current = () => {
      const recent = pulse.list({ sessionId: child, kind: HQ_JOURNAL_KIND.chatReport, limit: 2 })
      const question = pulse.list({
        sessionId: child,
        kind: HQ_JOURNAL_KIND.chatReport,
        needs: 'owner',
        status: 'open',
        limit: 1
      })[0]
      const latest =
        question?.source === 'worker-report-recovery' ? recent[0] : (question ?? recent[0])
      if (
        latest?.id !== report.id ||
        latest.status === 'dropped' ||
        (report.needs.startsWith('owner:') && latest.status !== 'open')
      ) {
        return null
      }
      return { since: latest.id === recent[0]?.id ? (recent[1]?.at ?? 0) + 1 : report.at }
    }
    const turn = current()
    if (!turn) {
      drop()
      return
    }
    const assignment = deps.parent(child)
    const direct = assignment?.sessionId
    const routed = reportRoute(deps, child)
    const parent = routed.target ?? undefined
    const forwarded = (id: string) =>
      pulse
        .list({
          sessionId: id,
          kind: HQ_JOURNAL_KIND.chatMessage,
          source: 'chat-send',
          since: Math.max(turn.since, assignment && assignment.at <= report.at ? assignment.at : 0),
          limit: 500
        })
        .some((row) => coversReport(row, report))
    if (
      forwarded(original) ||
      (parent && parent !== original && forwarded(parent)) ||
      (direct && direct !== original && direct !== parent && forwarded(direct))
    ) {
      pulse.record([journalEntryAsInput(job, { status: 'done' })])
      return
    }
    if (deps.now() - job.at >= DAY) {
      recover(job, report, 'delivery expired')
      return
    }
    if (direct && !parent && routed.skipped.length) {
      if (deps.now() - closedSince(pulse, routed.skipped) < SUCCESSOR_GRACE) {
        return
      }
      if (statusOf(report) === 'TURN REPORT') {
        pulse.record([journalEntryAsInput(job, { status: 'done' })])
      } else {
        recover(job, report, 'no open supervising chat')
      }
      return
    }
    const confirmed = () => {
      const target = deps.parent(child)
      if (!target || target.sessionId !== direct || direct === child) {
        return false
      }
      const now = reportRoute(deps, child)
      if (now.target !== parent || now.skipped.join() !== routed.skipped.join()) {
        return false
      }
      if (direct === original) {
        return target.at <= report.at
      }
      const successor = deps.successor ?? pulse.deliverySession
      return successor?.(original) === direct
    }
    if (!parent || !confirmed()) {
      recover(job, report, 'assignment changed')
      return
    }
    const ready = () =>
      deps.enabled() &&
      deps.openTabs?.()?.has(parent) &&
      (!deps.busy(child) || report.needs.startsWith('owner:')) &&
      routed.skipped.every((id) => !deps.busy(id)) &&
      (!deps.sameHost ||
        (sameHostPath(deps.sameHost, [child, ...routed.skipped, parent]) &&
          deps.sameHost(child, parent) &&
          (original === parent || deps.sameHost(original, parent))))
    if (!ready()) {
      return
    }
    const [from, to] = await Promise.all([
      deps.scope({ sessionId: child }),
      deps.scope({ sessionId: parent })
    ])
    const room = (scope: typeof from) =>
      scope.kind === 'overview' ? HQ_JOURNAL_ALL_ROOMS : scope.room
    const valid = () => {
      const worker = pulse.getSession(child)
      const receiver = pulse.getSession(parent)
      return (
        ready() &&
        worker &&
        receiver &&
        !hqSessionClosed(receiver) &&
        from.sessionId === child &&
        to.sessionId === parent &&
        room(from) === report.workspace &&
        room(from) === worker.workspace &&
        room(to) === receiver.workspace &&
        (room(to) === room(from) || to.kind === 'overview') &&
        receiver.worktreeId === to.worktreeId &&
        worker.worktreeId === from.worktreeId &&
        deps.now() - job.at < DAY &&
        current() &&
        confirmed() &&
        !forwarded(parent) &&
        (original === parent || !forwarded(original)) &&
        (!direct || direct === parent || direct === original || !forwarded(direct))
      )
    }
    if (!valid()) {
      return
    }
    const result = await deps.deliver(parent, notification(report), operationId, () => {
      if (!valid()) {
        throw new Error('The report or supervising chat changed before admission.')
      }
    })
    if (result) {
      accepted(
        job,
        report,
        result === true ? { sessionId: parent, at: deps.now(), kind: 'journaled' } : result
      )
    }
  }

  const pending = { kind: PENDING, source: SOURCE, status: 'open' } as const
  let running: Promise<void> | null = null
  let afterEntry: string | undefined
  async function drain() {
    if (!deps.enabled()) {
      return
    }
    const jobs = pulse.list({ ...pending, oldestFirst: true, afterEntry, limit: BATCH })
    afterEntry = jobs.length === BATCH ? jobs.at(-1)?.id : undefined
    for (const job of jobs) {
      try {
        await offer(job)
      } catch {
        console.warn('[hq-worker-report] pending delivery will be retried')
      }
    }
  }
  return {
    observe,
    pending: () => deps.enabled() && pulse.list({ ...pending, limit: 1 }).length > 0,
    flush: () =>
      (running ??= drain().finally(() => {
        running = null
      }))
  }
}
