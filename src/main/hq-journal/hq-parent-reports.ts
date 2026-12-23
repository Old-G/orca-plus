import {
  HQ_JOURNAL_ALL_ROOMS,
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_REPORT_SOURCE,
  type HqJournalEntry
} from '../../shared/hq-journal'
import { hqSessionClosed } from '../../shared/hq-sessions'
import { journalEntryAsInput } from './hq-journal-adapters'
import type { HqThreadsDeps } from './hq-journal-threads'
import { hqReportStatus } from '../hq-sessions/hq-report-status'
import { DELIVERY_CARD_SOURCE, currentReport } from './hq-current-report'
import { coversReport, notification } from './hq-report-notice'
import { PENDING, SOURCE, createHqReportOutcome, operationIdOf } from './hq-report-outcome'
import { SUCCESSOR_GRACE, closedSince, reportRoute, sameHostPath } from './hq-report-route'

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

  const { asks, continuationOf, continued, recover, superseded, accepted } =
    createHqReportOutcome(deps)

  /** With `card`, one more try for a report the owner was already asked about: a failed one leaves the card. */
  async function offer(job: HqJournalEntry, card?: HqJournalEntry) {
    const child = job.sessionId
    const original = job.refId
    const report = job.replyTo ? pulse.getEntry(job.replyTo) : null
    if (!original || !child || !report || report.sessionId !== child) {
      if (!card) {
        pulse.record([journalEntryAsInput(job, { status: 'dropped' })])
      }
      return
    }
    // The host refuses a new operation older than a day, so a card's try is dated by the card.
    const attempt = card ?? job
    const operationId = operationIdOf(attempt)
    // A host can commit before Pulse records the acceptance, including across a Lead change.
    let prior: NativeReceipt | null | undefined
    try {
      prior = await deps.receipt?.(operationIdOf(job))
      if (!prior && card) {
        prior = await deps.receipt?.(operationId)
      }
    } catch (error) {
      if (card || deps.now() - job.at < DAY) {
        throw error
      }
      recover(job, report, 'check the delivery receipt')
      return
    }
    if (prior) {
      accepted(job, report, prior, card)
      return
    }
    const current = () => {
      const { recent, latest } = currentReport(pulse, child)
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
      if (!card) {
        superseded(job, report, currentReport(pulse, child).latest)
      }
      return
    }
    // A continued chat has no Lead of its own; its work's Lead is that of the chat that continues it.
    const author = continuationOf(child) ?? child
    if (author !== child && !asks(report) && hqReportStatus(report.body) !== 'done') {
      pulse.record([journalEntryAsInput(job, { status: 'dropped' })])
      return
    }
    const assignment = deps.parent(author)
    const direct = assignment?.sessionId
    const routed = reportRoute(deps, author)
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
      pulse.record(
        [job, ...(card ? [card] : [])].map((x) => journalEntryAsInput(x, { status: 'done' }))
      )
      return
    }
    const giveUp = (reason: string) => {
      if (!card) {
        recover(job, report, reason)
      }
    }
    if (deps.now() - attempt.at >= DAY) {
      giveUp('delivery expired')
      return
    }
    if (direct && !parent && routed.skipped.length) {
      if (deps.now() - closedSince(pulse, routed.skipped) < SUCCESSOR_GRACE) {
        return
      }
      giveUp('no open supervising chat')
      return
    }
    // The assignment can move until admission; whoever holds the work now is the one to tell.
    const confirmed = () => {
      if ((continuationOf(child) ?? child) !== author || direct === child) {
        return false
      }
      const now = reportRoute(deps, author)
      return (
        deps.parent(author)?.sessionId === direct &&
        now.target === parent &&
        now.skipped.join() === routed.skipped.join()
      )
    }
    if (!parent || parent === child || !confirmed()) {
      giveUp('assignment changed')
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
        deps.now() - attempt.at < DAY &&
        (!card || pulse.getEntry(card.id)?.status === 'open') &&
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
        result === true ? { sessionId: parent, at: deps.now(), kind: 'journaled' } : result,
        card
      )
    }
  }

  /** An open card closes by itself when nothing is left to ask the owner. */
  async function review(card: HqJournalEntry) {
    const report = card.replyTo ? pulse.getEntry(card.replyTo) : null
    if (!report || !card.sessionId) {
      return
    }
    if (!asks(report) || continued(card.sessionId)) {
      pulse.record([journalEntryAsInput(card, { status: 'done' })])
      return
    }
    const job = pulse.list({ dedupeKey: `${SOURCE}:${report.id}`, limit: 1 })[0]
    if (job) {
      await offer(job, card)
    }
  }

  const pending = { kind: PENDING, source: SOURCE, status: 'open' } as const
  const cards = {
    kind: HQ_JOURNAL_KIND.chatReport,
    source: DELIVERY_CARD_SOURCE,
    status: 'open'
  } as const
  let running: Promise<void> | null = null
  function pages(
    query: typeof pending | typeof cards,
    run: (row: HqJournalEntry) => Promise<void>
  ) {
    let afterEntry: string | undefined
    return async () => {
      const rows = pulse.list({ ...query, oldestFirst: true, afterEntry, limit: BATCH })
      afterEntry = rows.length === BATCH ? rows.at(-1)?.id : undefined
      for (const row of rows) {
        try {
          await run(row)
        } catch {
          console.warn('[hq-worker-report] pending delivery will be retried')
        }
      }
    }
  }
  // Cards first: one made in this pass gets its next try in the next one.
  const passes = [pages(cards, review), pages(pending, (job) => offer(job))]
  async function drain() {
    for (const pass of passes) {
      if (deps.enabled()) {
        await pass()
      }
    }
  }
  return {
    observe,
    pending: () =>
      deps.enabled() &&
      [pending, cards].some((query) => pulse.list({ ...query, limit: 1 }).length > 0),
    flush: () =>
      (running ??= drain().finally(() => {
        running = null
      }))
  }
}
