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
import { carriedQuestion, DELIVERY_CARD_SOURCE, previousReportAt } from './hq-current-report'
import { coversReport, notification } from './hq-report-notice'
import { reportTurn, toldInTurn } from './hq-report-turn'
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
  /** The whole last answer of `turnId`, the chat's latest and finished turn; null for any other. */
  answer?: (child: string, turnId: string) => Promise<string | null>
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

  const { asks, continuationOf, continued, recover, standing, accepted } =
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
    // The host refuses a new operation older than a day, so a card's tries are dated by the card's day.
    const dayOf = (row: HqJournalEntry) => row.at + Math.floor((deps.now() - row.at) / DAY) * DAY
    const operationId = operationIdOf(card ?? job, card ? dayOf(card) : job.at)
    // A carried question may follow a card that was offered under its own ids.
    const first = card && pulse.list({ dedupeKey: `${SOURCE}:recovery:${report.id}`, limit: 1 })[0]
    const earlier = card
      ? [
          operationIdOf(job),
          operationIdOf(card, dayOf(card) - DAY),
          ...(first && first.id !== card.id
            ? [operationIdOf(first, dayOf(first)), operationIdOf(first, dayOf(first) - DAY)]
            : [])
        ]
      : []
    // A host can commit before Pulse records the acceptance, including across a Lead change.
    let prior: NativeReceipt | null | undefined
    try {
      for (const id of [...earlier, operationId]) {
        prior ??= await deps.receipt?.(id)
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
    if (!standing(report)) {
      const status = card ? 'done' : 'dropped'
      pulse.record([journalEntryAsInput(card ?? job, { status })])
      return
    }
    const since = previousReportAt(pulse, report) + 1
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
    const assignedAt = assignment && assignment.at <= report.at ? assignment.at : 0
    const sentTo = (id: string, from: number) =>
      pulse.list({
        sessionId: id,
        kind: HQ_JOURNAL_KIND.chatMessage,
        source: 'chat-send',
        since: Math.max(from, assignedAt),
        limit: 500
      })
    const turn = reportTurn(report)
    const answer = turn ? ((await deps.answer?.(child, turn).catch(() => null)) ?? null) : null
    const told = () =>
      [...new Set([original, parent, direct])].some(
        (id) => id && sentTo(id, since).some((row) => coversReport(row, report))
      ) ||
      // Only who gets the report now: an outcome sent to a former Lead is news to this one.
      (!!parent && toldInTurn(sentTo(parent, 0), report, answer))
    if (told()) {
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
    if (!card && deps.now() - job.at >= DAY) {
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
        (card ? pulse.getEntry(card.id)?.status === 'open' : deps.now() - job.at < DAY) &&
        standing(report) &&
        confirmed() &&
        !told()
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
    const leaves = card.kind === HQ_JOURNAL_KIND.chatReport && continued(card.sessionId)
    if (!asks(report) || leaves) {
      pulse.record([
        journalEntryAsInput(card, { status: 'done' }),
        ...(asks(report) ? [carriedQuestion(card, report.id, deps.now())] : [])
      ])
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
  const carried = { ...pending, source: DELIVERY_CARD_SOURCE } as const
  const queries = [cards, carried, pending]
  let running: Promise<void> | null = null
  function pages(query: (typeof queries)[number], run: (row: HqJournalEntry) => Promise<void>) {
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
  const passes = [pages(cards, review), pages(carried, review), pages(pending, (job) => offer(job))]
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
      deps.enabled() && queries.some((query) => pulse.list({ ...query, limit: 1 }).length > 0),
    flush: () =>
      (running ??= drain().finally(() => {
        running = null
      }))
  }
}
