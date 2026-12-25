// Custom build (hx-work-card, T2 10.12): the work card in the shade. One row in `works` per Lead plan in
// HQ/runs, built from the plan and the pulse records — waitings, approvals, ledger messages, sessions.
// It decides nothing and wakes no one: it reads the old tables and writes only `works` (no pulse event).
// The work ↔ chat link is inferred from the plan (Lead line, Chat cells) and agent_session_id; owner
// 10.12 (Lead decision 1): no new columns in old tables, open waitings no work claims are listed apart.
import {
  parseHqWorkPlan,
  type HqWorkPlan,
  type PulseWorkCard,
  type PulseWorkState
} from '../../../shared/hq-work-plan'
import { hqPlanRowDone } from '../../../shared/hq-plan-rows'
import type { PulseCore } from './pulse-core'
import { integer, optionalText, text } from './pulse-row-fields'
import { readWorkSnapshot, reviewWork, stoppedWorks } from './pulse-headquarters-snapshot'
import { checkpointPlan } from './pulse-headquarters-address'
import { workChats } from './pulse-work-chats'
import { readHqWorkPlans, retireGoneWorks } from './pulse-works-files'
import { findOwnerQuote } from './pulse-works-goal-find'
import { workTasks, workTaskSources, type WorkTaskSources } from './pulse-work-tasks'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
// Why a floor: «1 а» or «да» is in half the owner's messages — a match would prove nothing.
const MIN_VERIFIABLE_QUOTE = 8
const SAID_CLIP = 300

export type HqWorkPlanFile = {
  key: string
  path: string
  text: string
  /** The closed rows moved out of the plan; only `tasks` read them. */
  closedText?: string
  mtime: number
  fileId?: string | null
}

export type PulseWorksOptions = {
  /** Ledger author names that are the owner; empty = every outgoing ledger message counts. */
  ownerAuthors?: readonly string[]
  /** Words that open a plan Decision taken by the owner (his name); empty = none are marked. */
  ownerWords?: readonly string[]
}

export type PulseWorksSyncResult = {
  written: number
  unchanged: number
  /** Keys of the plans that built a card in this pass. */
  keys: string[]
  /** Open on-them waitings no work's chats claim — «без работы». */
  withoutWork: { waitingId: string; title: string; agentSessionId: string | null }[]
}

// Why: Google mail is forgotten on disconnect / after 30 days (pulse-ledger-forget); a card is a copy that
// purge would never reach, so no letter text, subject or link goes into it.
// Why 'gmail%': a forgotten thread is renamed to `gmail-removed:<id>` and must stay out too.
const MAIL_KEY = 'gmail%'
const MAIL_REF = 'slack:gmail:%'
const MAIL_TITLE = 'Mail thread'

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function goalOf(
  core: PulseCore,
  plan: HqWorkPlan,
  options: PulseWorksOptions
): PulseWorkCard['goal'] {
  const quote = plan.goQuote
  if (!quote) {
    return { text: plan.title, source: 'lead', link: null }
  }
  if (quote.replace(/\s+/g, '').length < MIN_VERIFIABLE_QUOTE) {
    return { text: quote, source: 'lead', link: null }
  }
  const found = findOwnerQuote(core, quote, options.ownerAuthors ?? [], MAIL_KEY)
  return found
    ? { text: quote, source: 'owner', link: found.link }
    : { text: quote, source: 'lead', link: null }
}

type WorkWaitings = {
  open: PulseWorkCard['waitingOn']
  said: PulseWorkCard['saidTo']
  approvals: PulseWorkCard['ownerDid']
}

function waitingsOf(core: PulseCore, chats: string[]): WorkWaitings {
  const result: WorkWaitings = { open: [], said: [], approvals: [] }
  if (chats.length === 0) {
    return result
  }
  const rows = core.db
    .prepare(
      'SELECT w.id, w.direction, w.status, w.title, w.created_at, w.sent_text, w.sent_at, ' +
        'p.name AS person, d.title AS decision_title, d.outcome, d.decided_at, ' +
        `(gc.key LIKE '${MAIL_KEY}' OR w.source_ref LIKE '${MAIL_REF}') AS is_mail ` +
        'FROM waitings w LEFT JOIN people p ON p.id = w.person_id ' +
        'LEFT JOIN conversations gc ON gc.id = w.conversation_id ' +
        'LEFT JOIN decisions d ON d.id = w.decision_id ' +
        `WHERE w.agent_session_id IN (${placeholders(chats.length)}) ORDER BY w.created_at, w.rowid`
    )
    .all(...chats)
  for (const row of rows) {
    const person = optionalText(row, 'person')
    if (row.direction === 'on-them' && row.status === 'open') {
      result.open.push({
        waitingId: text(row, 'id'),
        person,
        title: row.is_mail ? MAIL_TITLE : text(row, 'title'),
        since: integer(row, 'created_at')
      })
    }
    const sent = row.is_mail ? null : optionalText(row, 'sent_text')
    if (sent) {
      result.said.push({
        to: person ?? text(row, 'title'),
        text: sent.slice(0, SAID_CLIP),
        at: typeof row.sent_at === 'number' ? row.sent_at : integer(row, 'created_at'),
        link: null
      })
    }
    const outcome = optionalText(row, 'outcome')
    if (outcome) {
      result.approvals.push({
        what: `${outcome}: ${optionalText(row, 'decision_title') ?? text(row, 'title')}`,
        at: typeof row.decided_at === 'number' ? row.decided_at : null
      })
    }
  }
  return result
}

/** Outgoing ledger messages in the conversations the work's chats own. */
function ledgerSaid(core: PulseCore, chats: string[]): PulseWorkCard['saidTo'] {
  if (chats.length === 0) {
    return []
  }
  return core.db
    .prepare(
      'SELECT c.title, m.text, m.at, m.link FROM conversation_messages m ' +
        'JOIN conversations c ON c.id = m.conversation_id ' +
        `WHERE m.direction = 'out' AND c.key NOT LIKE '${MAIL_KEY}' AND c.session_id IN (${placeholders(chats.length)}) ORDER BY m.at`
    )
    .all(...chats)
    .map((row) => ({
      to: text(row, 'title'),
      text: text(row, 'text').slice(0, SAID_CLIP),
      at: integer(row, 'at'),
      link: optionalText(row, 'link')
    }))
}

function lastActivity(core: PulseCore, chats: string[]): number {
  if (chats.length === 0) {
    return 0
  }
  const row = core.db
    .prepare(
      `SELECT MAX(last_activity_at) AS at FROM sessions WHERE session_id IN (${placeholders(chats.length)})`
    )
    .get(...chats)
  return row && typeof row.at === 'number' ? row.at : 0
}

function stateOf(
  plan: HqWorkPlan,
  open: PulseWorkCard['waitingOn'],
  lastMove: number,
  now: number
): { state: PulseWorkState; why: string } {
  if (plan.closed) {
    return { state: 'done', why: 'план закрыт' }
  }
  if (plan.rows.length > 0 && plan.rows.every((row) => hqPlanRowDone(row.status))) {
    return { state: 'done', why: 'все строки DONE' }
  }
  if (now - lastMove > WEEK_MS) {
    return { state: 'done', why: '7 дней без движения' }
  }
  if (open.length > 0) {
    const who = [...new Set(open.map((item) => item.person ?? item.title))]
    return { state: 'waiting', why: `ждём: ${who.join(', ')}` }
  }
  if (plan.leadPaused) {
    return { state: 'waiting', why: 'у плана нет лида' }
  }
  return { state: 'going', why: 'строки в работе' }
}

/** The card for one plan; reads only. */
export function buildWorkCard(
  core: PulseCore,
  file: HqWorkPlanFile,
  plan: HqWorkPlan,
  options: PulseWorksOptions = {},
  sources: WorkTaskSources = workTaskSources(core)
): PulseWorkCard {
  const chats = workChats(core, plan)
  const waitings = waitingsOf(core, chats)
  const lastMove = Math.max(file.mtime, lastActivity(core, chats))
  const { state, why } = stateOf(plan, waitings.open, lastMove, core.clock.now())
  const ownerWords = options.ownerWords ?? []
  const ownerDecisions = plan.decisions
    .filter((line) => ownerWords.some((word) => line.includes(word)))
    .map((what) => ({ what, at: null }))
  return {
    key: plan.key,
    title: plan.title,
    planPath: file.path,
    goal: goalOf(core, plan, options),
    state,
    stateWhy: why,
    chats,
    rows: plan.rows.map((row) => ({
      id: row.id,
      status: row.status,
      done: hqPlanRowDone(row.status)
    })),
    waitingOn: waitings.open,
    decided: plan.decisions,
    saidTo: [...waitings.said, ...ledgerSaid(core, chats)].sort((a, b) => a.at - b.at),
    ownerDid: [...ownerDecisions, ...waitings.approvals],
    tasks: workTasks(file, sources)
  }
}

function withoutWork(core: PulseCore, claimed: Set<string>): PulseWorksSyncResult['withoutWork'] {
  return core.db
    .prepare(
      "SELECT id, title, agent_session_id FROM waitings WHERE direction = 'on-them' AND status = 'open' " +
        'ORDER BY created_at, rowid'
    )
    .all()
    .filter((row) => {
      const session = optionalText(row, 'agent_session_id')
      return session === null || !claimed.has(session)
    })
    .map((row) => ({
      waitingId: text(row, 'id'),
      title: text(row, 'title'),
      agentSessionId: optionalText(row, 'agent_session_id')
    }))
}

/** Rebuilds every plan's card; writes `works` only where the card changed. */
export function syncWorks(
  core: PulseCore,
  files: readonly HqWorkPlanFile[],
  options: PulseWorksOptions = {}
): PulseWorksSyncResult {
  const sources = workTaskSources(core)
  const plans = files.flatMap((file) => {
    const plan = parseHqWorkPlan(file.key, file.text)
    return plan ? [{ plan, file, card: buildWorkCard(core, file, plan, options, sources) }] : []
  })
  const cards = plans.map((p) => p.card)
  const claimed = new Set(cards.flatMap((card) => card.chats))
  let written = 0
  core.transaction(() => {
    const now = core.clock.now()
    const current = core.db.prepare('SELECT card, updated_at, gone_at FROM works WHERE key = ?')
    // Why gone_at = NULL: a plan that comes back (renamed back, restored) is live again.
    const upsert = core.db.prepare(
      'INSERT INTO works (key, title, plan_path, goal_text, goal_source, state, state_why, card, ' +
        'created_at, updated_at, gone_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL) ' +
        'ON CONFLICT(key) DO UPDATE SET ' +
        'title = excluded.title, plan_path = excluded.plan_path, goal_text = excluded.goal_text, ' +
        'goal_source = excluded.goal_source, state = excluded.state, state_why = excluded.state_why, ' +
        'card = excluded.card, updated_at = excluded.updated_at, gone_at = NULL'
    )
    const keys = new Set(cards.map((c) => c.key))
    for (const { card, plan, file } of plans) {
      checkpointPlan(core, plan, card, file.fileId ?? null, keys, file.text)
      const json = JSON.stringify(card)
      const stored = current.get(card.key)
      if (stored && stored.card === json && stored.gone_at === null) {
        continue
      }
      // Why: Headquarters sorts by updated_at; a row's chat or project is no news there.
      const onlyTasksChanged =
        stored && stored.gone_at === null && withoutTasks(parseCard(stored)) === withoutTasks(card)
      upsert.run(
        card.key,
        card.title,
        card.planPath,
        card.goal.text,
        card.goal.source,
        card.state,
        card.stateWhy,
        json,
        now,
        onlyTasksChanged ? integer(stored, 'updated_at') : now
      )
      written++
    }
  })
  return {
    written,
    unchanged: cards.length - written,
    keys: cards.map((card) => card.key),
    withoutWork: withoutWork(core, claimed)
  }
}

function parseCard(row: Record<string, unknown>): PulseWorkCard {
  // Why a plain parse: the card is only ever written by syncWorks above from a typed PulseWorkCard.
  const card: PulseWorkCard = JSON.parse(String(row.card))
  // Why: the card of a plan gone before the build that added `tasks` is never rewritten.
  return { ...card, tasks: card.tasks ?? [] }
}

function withoutTasks(card: PulseWorkCard): string {
  return JSON.stringify({ ...card, tasks: undefined })
}

export function pulseWorks(core: () => PulseCore) {
  return {
    review: (input: unknown) => reviewWork(core(), input),
    headquarters: (room: string | null) => readWorkSnapshot(core(), room),
    ...stoppedWorks(core),
    sync: (files: readonly HqWorkPlanFile[], options?: PulseWorksOptions) =>
      syncWorks(core(), files, options),
    syncFromRuns: async (
      runsDir: string,
      options?: PulseWorksOptions
    ): Promise<PulseWorksSyncResult & { gone: number }> => {
      const files = await readHqWorkPlans(runsDir)
      const result = syncWorks(core(), files, options)
      return { ...result, gone: await retireGoneWorks(core(), runsDir, files, result.keys) }
    },
    /** A live work; a gone one (plan removed or renamed) reads as none. */
    get: (key: string): PulseWorkCard | null => {
      const row = core()
        .db.prepare('SELECT card FROM works WHERE key = ? AND gone_at IS NULL')
        .get(key)
      return row ? parseCard(row) : null
    },
    /** The live works, newest first. */
    list: (): PulseWorkCard[] =>
      core()
        .db.prepare('SELECT card FROM works WHERE gone_at IS NULL ORDER BY updated_at DESC, key')
        .all()
        .map(parseCard),
    /** The works whose plan is gone, with when that was seen — for their pages only. */
    listGone: (): { card: PulseWorkCard; goneAt: number }[] =>
      core()
        .db.prepare('SELECT card, gone_at FROM works WHERE gone_at IS NOT NULL ORDER BY key')
        .all()
        .map((row) => ({ card: parseCard(row), goneAt: integer(row, 'gone_at') }))
  }
}
