// Custom build (hq-plus-routing): carries out HQ/routing.yaml. For the evening Codex review it opens
// one «Codex: починить» chat per project in a fresh worktree, hands it the findings, and gives the
// findings that chat's thread address — so a finding with an address is taken, one without is not.
/* eslint-disable max-lines -- Why: one routing service over the Codex fix, the rule and the journal rows; split when it next grows */
import { join } from 'node:path'
import {
  HQ_AUTONOMY_FILE,
  hqCodexFixLevelFor,
  parseHqAutonomy,
  type HqAutonomyConfig
} from '../../shared/hq-autonomy'
import {
  HQ_JOURNAL_KIND,
  HQ_JOURNAL_MAX_LIMIT,
  type HqJournalEntry,
  type HqJournalInput
} from '../../shared/hq-journal'
import {
  HQ_FIX_MAX_LEVEL,
  HQ_ROUTING_FILE,
  HQ_ROUTING_KIND,
  HQ_ROUTING_SOURCE,
  type HqRouteAction,
  type HqRouteResult,
  type HqRouteStartFailed,
  type HqRouteWorking
} from '../../shared/hq-routing'
import { journalEntryAsInput } from '../hq-journal/hq-journal-adapters'
import type { HqJournalPulse } from '../hq-journal/hq-journal-collect'
import type { HqBackgroundChatLaunch } from '../hq-today/hq-background-chat'
import {
  HQ_CODEX_FIX_MAX_ROUNDS,
  hqCodexFixFollowUp,
  hqCodexFixPrompt,
  hqFindingLevel,
  hqFixRounds,
  hqLeftToFixer,
  hqLocalDay,
  hqReviewedCommits,
  hqStartOfDay,
  planHqCodexFix
} from './hq-routing-codex-fix'
import { planHqReportFix } from './hq-routing-report-fix'
import {
  HQ_FIX_LAUNCH_KEY,
  HQ_FIX_MORE_KEY,
  HQ_FIX_START_RETRIES,
  hqRetryStartFailed,
  type HqFixerStart
} from './hq-routing-start-retry'
import { parseHqRouting } from './hq-routing-rules'
import { createLateWork, mapAtMost } from './hq-routing-pool'
import type { HqFindingOpenMrCheck } from './hq-finding-open-mr'
import {
  hqAwaitingChat,
  hqSettledUnclearMrCards,
  hqUnclearMrCard,
  splitHqFindingsByOpenMr,
  type HqOpenMrSplit
} from './hq-routing-open-mr'

// Why: a launch that failed is tried again within the evening, not every five minutes.
const RETRY_AFTER_MS = 60 * 60_000
// Custom build (hq-fix-now-all): chats started at once by one pass, and how long one may take.
const CARRY_AT_ONCE = 3
const CARRY_TIMEOUT_MS = 2 * 60_000
// Why: «Fix now» answers once the chat did, within the phone's 150 s wait for the press.
const START_LOOK_MS = 2_000
const START_LOOKS = 30
const PRESS_LIMIT_MS = 130_000
export const HQ_CODEX_FIX_CHAT_NAME = 'Codex: починить'

export type HqRoutingDeps = {
  enabled: () => boolean
  hqPath: () => string | null
  readText: (path: string) => Promise<string | null>
  /** Custom build (Codex 07.12 r2): HQ autonomy.yaml; an unreadable file is refused, only a missing one is absent. */
  readAutonomy?: (path: string) => Promise<HqAutonomyConfig>
  pulse: Pick<HqJournalPulse, 'list' | 'record' | 'noteSessions'> & {
    /** One journal row by id; the start retry reads its findings this way, not from the latest rows. */
    getEntry?: (id: string) => HqJournalEntry | null
    /** Custom build (codex-fix-skip, owner 23.12): open findings a never-started chat gives back. */
    releaseFindings: (ids: readonly string[], address: string) => void
    /** Custom build (hq-chat-roles): a chat that could not be prepared gives its thread back. */
    releaseAddress: (sessionId: string, address: string, at: number) => boolean
  }
  /** The project's repo in Orca; null when none is open. */
  workspaceFor: (
    project: string
  ) => Promise<{ repoId: string; repoPath: string; name: string } | null>
  /** The branch holding the newest of these commits; null leaves the repo's default. */
  baseBranch: (repoPath: string, commits: readonly string[]) => Promise<string | null>
  launch: (target: {
    repoId: string
    name: string
    baseBranch?: string
  }) => Promise<HqBackgroundChatLaunch>
  limit: (sessionId: string) => Promise<boolean>
  nameChat: (sessionId: string, name: string) => Promise<void>
  deliver: (sessionId: string, prompt: string) => Promise<boolean>
  freePercent: () => number | null
  /** Custom build (codex-fix-skip, owner 23.12): one pass's check whether a finding's code sits in an open MR (Fixer's). */
  findingOpenMrCheck: (options: { fetch: boolean }) => HqFindingOpenMrCheck
  /** Custom build (hq-fix-start-retry): whether a fixing chat's Claude started; null when unreadable. With
   *  `findings` it reads back to the messages that handed them over. */
  fixerStart?: (sessionId: string, findings?: readonly string[]) => Promise<HqFixerStart | null>
  /** Hands a chat that never started its task again; defaults to `deliver`. */
  redeliver?: (sessionId: string, prompt: string) => Promise<boolean>
  now: () => number
  sleep?: (ms: number) => Promise<void>
  log: (message: string) => void
}

export type HqRouteOptions = {
  dryRun?: boolean
  manual?: boolean
  since?: number
  /** Custom build (hq-fix-now-all): «Fix now» on this report (`updates/codex-review-….md`) — all its findings. */
  report?: string
}

export type HqRoutingService = {
  run: (options?: HqRouteOptions) => Promise<HqRouteResult>
}

export function createHqRouting(deps: HqRoutingDeps): HqRoutingService {
  const readAutonomy =
    deps.readAutonomy ?? (async (path: string) => parseHqAutonomy(await deps.readText(path)))
  const failedAt = new Map<string, number>()
  let running: Promise<HqRouteResult> | null = null
  const lateWork = createLateWork()

  const actionRow = (
    action: HqRouteAction,
    title: string,
    needs: string,
    dedupeKey: string | null
  ): HqJournalInput => ({
    workspace: action.workspace,
    kind: HQ_ROUTING_KIND.action,
    project: action.project,
    address: action.address,
    sessionId: action.sessionId,
    personId: null,
    title,
    body: action.findings.join('\n'),
    needs,
    status: needs === 'nobody' ? 'done' : 'open',
    replyTo: null,
    refKind: action.sessionId ? 'session' : null,
    refId: action.sessionId,
    source: HQ_ROUTING_SOURCE,
    dedupeKey
  })

  /** The fixing chat each project got today, from the journal itself. */
  const todaysChats = (now: number): Map<string, { sessionId: string; address: string }> => {
    const today = new Map<string, { sessionId: string; address: string }>()
    for (const row of deps.pulse.list({
      kind: HQ_ROUTING_KIND.action,
      source: HQ_ROUTING_SOURCE,
      since: hqStartOfDay(now),
      oldestFirst: true,
      limit: HQ_JOURNAL_MAX_LIMIT
    })) {
      // Why these two (Codex 31.12): a retry of an old chat is dated today and gives it nothing new.
      const handed = [HQ_FIX_LAUNCH_KEY, HQ_FIX_MORE_KEY].some((key) =>
        row.dedupeKey?.startsWith(key)
      )
      if (handed && row.project && row.sessionId && row.address) {
        today.set(row.project, { sessionId: row.sessionId, address: row.address })
      }
    }
    return today
  }

  const commitsOf = async (hqPath: string, findings: HqJournalEntry[]): Promise<string[]> => {
    const file = findings.find((finding) => finding.refKind === 'file')?.refId
    const report = file ? await deps.readText(join(hqPath, file)) : null
    return report
      ? hqReviewedCommits(
          report,
          findings.map((finding) => finding.title)
        )
      : []
  }

  /** Custom build (codex-fix-skip, owner 23.12): one split for the evening pass, «Fix now» and the start retry. */
  const openMrSplitter = (hqPath: string, autonomy: HqAutonomyConfig, dryRun: boolean) => {
    const check = deps.findingOpenMrCheck({ fetch: !dryRun })
    return (findings: readonly HqJournalEntry[]): Promise<HqOpenMrSplit> =>
      splitHqFindingsByOpenMr(
        {
          check,
          repoPathOf: async (project) => (await deps.workspaceFor(project))?.repoPath ?? null,
          commitsOf: (finding) => commitsOf(hqPath, [finding])
        },
        findings,
        autonomy
      )
  }

  /** The commits a chat is told of, and those its worktree starts from: never another finding's open MR. */
  const commitsFor = async (
    hqPath: string,
    findings: HqJournalEntry[],
    { outside }: HqOpenMrSplit
  ): Promise<{ commits: string[]; base: string[]; main: string | null }> => {
    const placed = findings.flatMap((finding) => outside.get(finding.id) ?? [])
    if (placed.length < findings.length) {
      const commits = await commitsOf(hqPath, findings)
      return { commits, base: commits, main: null }
    }
    return {
      commits: [...new Set(placed.flatMap((item) => item.commits))],
      base: [...new Set(placed.flatMap((item) => item.unlanded))],
      main: placed[0]?.main ?? null
    }
  }

  const take = (findings: HqJournalEntry[], address: string): void => {
    deps.pulse.record(findings.map((finding) => journalEntryAsInput(finding, { address })))
  }

  const ownerCards = (): HqJournalEntry[] =>
    deps.pulse.list({
      kind: HQ_ROUTING_KIND.action,
      source: HQ_ROUTING_SOURCE,
      needs: 'owner:decide',
      limit: HQ_JOURNAL_MAX_LIMIT
    })

  /** The day's «autonomy 0» and refusal cards of a project, newest first. */
  const autonomyCards = (project: string, now: number) => {
    const day = hqLocalDay(now)
    const suggestKey = `routing:codex-suggest:${project}:${day}`
    const refusedKey = `routing:codex-refused:${project}:${day}`
    const all = deps.pulse
      .list({
        kind: HQ_ROUTING_KIND.action,
        source: HQ_ROUTING_SOURCE,
        since: hqStartOfDay(now),
        limit: HQ_JOURNAL_MAX_LIMIT
      })
      .filter(
        (row) =>
          row.needs === 'owner:decide' &&
          (row.dedupeKey?.startsWith(suggestKey) || row.dedupeKey?.startsWith(refusedKey))
      )
      .sort((a, b) => b.at - a.at)
    return { suggestKey, refusedKey, all }
  }

  /** Custom build (hq-fix-start-retry): fixing chats that never started, each sent its task again when due. */
  const startFailed = async (
    now: number,
    dryRun: boolean,
    autonomy: HqAutonomyConfig,
    split: (findings: readonly HqJournalEntry[]) => Promise<HqOpenMrSplit>,
    hqPath: string,
    scope?: ReadonlySet<string>
  ) => {
    const { fixerStart } = deps
    if (!fixerStart) {
      return { list: [], ids: new Set<string>(), problems: [] as string[] }
    }
    const list = await hqRetryStartFailed(
      {
        list: (query) => deps.pulse.list(query),
        record: (inputs) => deps.pulse.record(inputs),
        findingsById: (ids) => {
          const { getEntry } = deps.pulse
          if (getEntry) {
            return ids.flatMap((id) => getEntry(id) ?? [])
          }
          const wanted = new Set(ids)
          return deps.pulse
            .list({ kind: HQ_JOURNAL_KIND.reviewFinding, limit: HQ_JOURNAL_MAX_LIMIT })
            .filter((row) => wanted.has(row.id))
        },
        allowed: (project) => hqCodexFixLevelFor(autonomy, project) > 0,
        buildPrompt: async (launch, findings) => {
          const project = launch.project ?? ''
          const workspace = await deps.workspaceFor(project)
          if (!workspace) {
            return { skip: `project ${project} is not open in Orca` }
          }
          // Why (codex-fix-skip, owner 23.12): an MR opened since the launch is Fixer's; the retry asks again.
          const placed = await split(findings)
          const outside = new Set(placed.outside.keys())
          const own = findings.filter((finding) => !hqLeftToFixer(autonomy, finding, outside))
          // Why (Codex 23.12): the rest go back to routing — an unsent one left on this chat would look handled for good.
          const release = findings.filter((row) => !own.includes(row)).map((row) => row.id)
          if (own.length === 0) {
            return { skip: 'its findings are in an open MR or cannot be placed', release }
          }
          return {
            prompt: hqCodexFixPrompt({
              projectName: workspace.name,
              project,
              address: launch.address ?? '',
              level: hqCodexFixLevelFor(autonomy, project),
              findings: own,
              commits: (await commitsFor(hqPath, own, placed)).commits
            }),
            release
          }
        },
        release: (ids, address) => deps.pulse.releaseFindings(ids, address),
        scope,
        fixerStart,
        redeliver: deps.redeliver ?? deps.deliver,
        log: deps.log
      },
      now,
      HQ_JOURNAL_MAX_LIMIT,
      dryRun,
      scope !== undefined
    )
    return {
      list,
      ids: new Set(list.flatMap((item) => item.findings)),
      problems: list
        .filter((item) => item.state === 'gave_up')
        .map(
          (item) =>
            `The fixing chat on ${item.address ?? item.sessionId} did not start after ${HQ_FIX_START_RETRIES} retries — its findings wait for the owner.`
        )
    }
  }

  const carryOut = async (
    hqPath: string,
    action: HqRouteAction,
    findings: HqJournalEntry[],
    placed: HqOpenMrSplit,
    now: number,
    manual: boolean
  ): Promise<HqRouteAction> => {
    const count = `${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`
    const cards = autonomyCards(action.project, now)
    // Why not rethink: it is planned before the level is read, refused file or not.
    if (action.kind !== 'suggest' && action.kind !== 'rethink') {
      // Codex r2 08.12: the file was accepted (a fixing chat may follow) — the day's refusal is settled.
      const settled = cards.all.filter(
        (row) => row.status === 'open' && row.dedupeKey?.startsWith(cards.refusedKey)
      )
      if (settled.length > 0) {
        deps.pulse.record(settled.map((row) => journalEntryAsInput(row, { status: 'done' })))
      }
    }
    if (action.kind === 'suggest') {
      const [ownKey, otherKey] = action.refused
        ? [cards.refusedKey, cards.suggestKey]
        : [cards.suggestKey, cards.refusedKey]
      // Why apart (Codex 07.12, r2; both ways since 08.12): the day's card of the other kind — «autonomy 0»
      // or the refusal — is settled, so one card stays to act on. When the day's last card is of the other
      // kind (open or dismissed, Codex r2), this kind comes back under a new key — the old one would be a
      // no-op write; otherwise the owner's own close of this kind stands.
      const stale = cards.all.filter(
        (row) => row.status === 'open' && row.dedupeKey?.startsWith(otherKey)
      )
      const own = cards.all.filter((row) => row.dedupeKey?.startsWith(ownKey))
      const last = cards.all[0]
      const flipped = !!last && !last.dedupeKey?.startsWith(ownKey)
      const key =
        own.find((row) => row.status === 'open')?.dedupeKey ??
        (flipped && own.length > 0 ? `${ownKey}:after:${last.id}` : (own[0]?.dedupeKey ?? ownKey))
      deps.pulse.record([
        ...stale.map((row) => journalEntryAsInput(row, { status: 'done' })),
        actionRow(
          action,
          action.refused
            ? `Codex: ${count} in ${action.project}; autonomy.yaml refused (format or read) — fix it or open a fixing chat?`
            : `Codex: ${count} in ${action.project}; autonomy 0 — open a fixing chat?`,
          'owner:decide',
          key
        )
      ])
      return action
    }
    if (action.kind === 'wait') {
      const card = action.unclearMr ? hqUnclearMrCard(action, ownerCards(), now) : null
      if (card) {
        deps.log(`routing: ${card.title}`)
        deps.pulse.record([card])
      }
      return action
    }
    if (action.kind === 'rethink') {
      deps.pulse.record(
        findings.map((finding) =>
          actionRow(
            { ...action, findings: [finding.id] },
            `Codex: rethink the approach — back after ${HQ_CODEX_FIX_MAX_ROUNDS} fixes in ${action.project}: ${finding.title}`,
            'owner:decide',
            `routing:codex-rethink:${finding.id}`
          )
        )
      )
      return action
    }
    const { commits, base, main } = await commitsFor(hqPath, findings, placed)
    if (action.kind === 'continue' && action.sessionId && action.address) {
      if (
        await deps.deliver(
          action.sessionId,
          hqCodexFixFollowUp({
            findings,
            commits,
            project: action.project,
            address: action.address,
            level: action.level ?? 1
          })
        )
      ) {
        take(findings, action.address)
        deps.pulse.record([
          actionRow(
            action,
            `Codex: ${count} more handed to ${action.address}`,
            'nobody',
            `${HQ_FIX_MORE_KEY}${action.sessionId}:${now}`
          )
        ])
        return action
      }
      deps.log(
        `routing: the chat on ${action.address} did not take more findings; opening a new one`
      )
    }
    const retryAt = (failedAt.get(action.project) ?? 0) + RETRY_AFTER_MS
    if (!manual && now < retryAt) {
      return {
        ...action,
        kind: 'wait',
        note: 'the last launch failed; tried again within the hour'
      }
    }
    const fail = (error: string): HqRouteAction => {
      failedAt.set(action.project, now)
      deps.log(`routing: no fixing chat for ${action.project}: ${error}`)
      deps.pulse.record([
        actionRow(
          { ...action, address: null, sessionId: null },
          `Codex: ${count} in ${action.project} — the fixing chat did not start: ${error}`,
          'owner:decide',
          `routing:codex-fix-failed:${action.project}:${hqLocalDay(now)}`
        )
      ])
      return { ...action, note: error }
    }
    const workspace = await deps.workspaceFor(action.project)
    if (!workspace) {
      return fail(`project ${action.project} is not open in Orca`)
    }
    // Why: landed code is on the default branch; the workspace's own default may be a release branch without it.
    const baseBranch =
      base.length === 0 && main ? main : await deps.baseBranch(workspace.repoPath, base)
    const stamp = new Date(now)
    const minute = `${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}`
    const launched = await deps.launch({
      repoId: workspace.repoId,
      name: `codex-fix-${hqLocalDay(now)}-${minute}`,
      ...(baseBranch ? { baseBranch } : {})
    })
    if (!launched.ok) {
      return fail(launched.error)
    }
    const address = action.address ?? ''
    // Custom build (hq-chat-roles): the thread is the chat's before its first turn, so the sessions
    // sweep does not give the open, unaddressed chat a fresh `-2` address meanwhile.
    deps.pulse.noteSessions([
      {
        sessionId: launched.sessionId,
        address,
        agent: 'claude',
        worktreeId: launched.worktreeId,
        workspace: action.workspace,
        project: action.project,
        state: 'working',
        contextPct: null,
        parentSessionId: null,
        taskRef: null,
        at: now
      }
    ])
    // Why: the findings quote code and commit text; full access would let them steer the chat.
    if (!(await deps.limit(launched.sessionId))) {
      // Why: left on the thread, the empty chat would be continued next time with full access.
      deps.pulse.releaseAddress(launched.sessionId, address, now)
      return fail('the chat could not be switched to Full access')
    }
    await deps.nameChat(launched.sessionId, `${HQ_CODEX_FIX_CHAT_NAME} · ${workspace.name}`)
    const prompt = hqCodexFixPrompt({
      projectName: workspace.name,
      project: action.project,
      address,
      level: action.level ?? 1,
      findings,
      commits
    })
    if (!(await deps.deliver(launched.sessionId, prompt))) {
      return fail('the chat did not take the findings')
    }
    take(findings, address)
    const opened = { ...action, sessionId: launched.sessionId }
    deps.pulse.record([
      {
        ...actionRow(
          opened,
          `${HQ_CODEX_FIX_CHAT_NAME} · ${workspace.name}: ${count}${baseBranch ? ` from ${baseBranch}` : ''}`,
          'nobody',
          `routing:codex-fix:${launched.sessionId}`
        ),
        // Why (hq-fix-start-retry): the start retry's pause counts from the launch on the router's own clock.
        at: now
      }
    ])
    failedAt.delete(action.project)
    return opened
  }

  const carryAll = async (
    hqPath: string,
    actions: HqRouteAction[],
    rows: readonly HqJournalEntry[],
    placed: HqOpenMrSplit,
    now: number,
    manual: boolean
  ): Promise<HqRouteAction[]> => {
    const byId = new Map(rows.map((finding) => [finding.id, finding]))
    const one = (action: HqRouteAction): Promise<HqRouteAction> => {
      if (action.kind === 'open' && action.note) {
        deps.log(`routing: ${action.project}: ${action.note}`)
      }
      const starting =
        action.kind === 'open' || action.kind === 'continue' ? { starting: true as const } : {}
      if (lateWork.busy(action.project)) {
        return Promise.resolve({
          ...action,
          ...starting,
          note: 'still starting from the last pass'
        })
      }
      const findings = action.findings.flatMap((id) => byId.get(id) ?? [])
      const work = carryOut(hqPath, action, findings, placed, now, manual).catch(
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          deps.log(`routing: ${action.project} failed: ${message}`)
          return { ...action, note: message }
        }
      )
      return lateWork.orAfter(action.project, work, CARRY_TIMEOUT_MS, () => ({
        ...action,
        ...starting,
        note: 'still starting after 2 min'
      }))
    }
    return mapAtMost(actions, CARRY_AT_ONCE, one)
  }

  /** The report's own rows. Why (Codex 09.12): read by report, so newer reports never push its P1 rows past
   *  the limit; a read still cut at the limit keeps the report open. */
  const reportRows = (report: string): HqJournalEntry[] =>
    deps.pulse.list({
      kind: HQ_JOURNAL_KIND.reviewFinding,
      refId: report,
      limit: HQ_JOURNAL_MAX_LIMIT
    })

  /** Why (Codex 12.12): minor findings never hold a report open, so only a chat holding a P0–P2 is unconfirmed. */
  const holdingReport = (
    list: readonly HqRouteStartFailed[],
    rows: readonly HqJournalEntry[]
  ): HqRouteStartFailed[] => {
    const ids = new Set(rows.map((row) => row.id))
    const serious = new Set(
      rows.filter((row) => (hqFindingLevel(row) ?? 9) <= HQ_FIX_MAX_LEVEL).map((row) => row.id)
    )
    return list.filter((item) =>
      item.findings.some((id) => (item.state === 'unconfirmed' ? serious : ids).has(id))
    )
  }

  /** Owner 31.12: «Fix now» said «not confirmed» of a chat already at work. It waits a while for the chats'
   *  first answer, outside the pass's lock, and says which ones work. */
  const confirmStarts = async (
    report: string,
    result: HqRouteResult,
    pressedAt: number
  ): Promise<HqRouteResult> => {
    const { fixerStart } = deps
    const hqPath = deps.hqPath()
    const waitedFor = [
      ...result.actions.filter((action) => !action.note && !action.starting),
      ...(result.startFailed ?? [])
    ].flatMap(({ project, address, sessionId, findings }) =>
      sessionId ? [{ project, address, sessionId, findings }] : []
    )
    if (!fixerStart || !hqPath) {
      return result
    }
    if (waitedFor.length === 0) {
      return { ...result, working: [] }
    }
    const sleep =
      deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    try {
      const autonomy = await readAutonomy(join(hqPath, HQ_AUTONOMY_FILE))
      const split = openMrSplitter(hqPath, autonomy, true)
      const look = async (): Promise<HqRouteStartFailed[]> => {
        const rows = reportRows(report)
        const ids = new Set(rows.map((row) => row.id))
        const { list } = await startFailed(deps.now(), true, autonomy, split, hqPath, ids)
        return holdingReport(list, rows)
      }
      let unanswered = await look()
      for (
        let looks = 0;
        looks < START_LOOKS &&
        deps.now() - pressedAt < PRESS_LIMIT_MS &&
        unanswered.some((item) => item.state === 'unconfirmed' && !item.failed && item.sessionId);
        looks += 1
      ) {
        await sleep(START_LOOK_MS)
        unanswered = await look()
      }
      const listed = new Set(unanswered.map((item) => item.sessionId))
      const working = new Map<string, HqRouteWorking>()
      for (const chat of waitedFor) {
        if (listed.has(chat.sessionId) || working.has(chat.sessionId)) {
          continue
        }
        // Why asked again: a chat whose findings went back to routing leaves the list without a start.
        if ((await fixerStart(chat.sessionId).catch(() => null))?.state === 'started') {
          const { project, address, sessionId } = chat
          working.set(sessionId, { project, address, sessionId })
        }
      }
      // Why: a pass that ran meanwhile may have given a finding back; closing the report would lose it.
      const loose = new Set(
        hqAwaitingChat(reportRows(report))
          .filter((row) => (hqFindingLevel(row) ?? 9) <= HQ_FIX_MAX_LEVEL)
          .map((row) => row.id)
      )
      const returned = waitedFor.flatMap((chat): HqRouteStartFailed[] => {
        const findings = chat.findings.filter((id) => loose.delete(id))
        return findings.length > 0
          ? [{ ...chat, findings, attempts: 0, state: 'returned', nextAt: null }]
          : []
      })
      return {
        ...result,
        startFailed: [...unanswered, ...returned],
        working: [...working.values()]
      }
    } catch (error) {
      // Why: the chats are open whatever this look says.
      deps.log(
        `routing: starts not read: ${error instanceof Error ? error.message : String(error)}`
      )
      return result
    }
  }

  // Custom build (hq-fix-now-p1-only, hq-fix-p2): the owner pressed «Fix now» on a report — its P0–P2 findings, now.
  const runReport = async (
    hqPath: string,
    report: string,
    dryRun: boolean
  ): Promise<HqRouteResult> => {
    const now = deps.now()
    const autonomy = await readAutonomy(join(hqPath, HQ_AUTONOMY_FILE))
    const listed = reportRows(report)
    const partial = listed.length >= HQ_JOURNAL_MAX_LIMIT
    const ofReport = (row: HqJournalEntry): boolean => row.refId === report
    const ids = new Set(listed.filter(ofReport).map((row) => row.id))
    const settled = new Map<string, string | null>()
    for (const row of deps.pulse.list({
      kind: HQ_ROUTING_KIND.settled,
      limit: HQ_JOURNAL_MAX_LIMIT
    })) {
      if (row.refId && ids.has(row.refId) && !settled.has(row.refId)) {
        settled.set(row.refId, row.links.find((link) => link.kind === 'commit')?.id ?? null)
      }
    }
    const split = openMrSplitter(hqPath, autonomy, dryRun)
    const unstarted = await startFailed(now, dryRun, autonomy, split, hqPath, ids)
    // Why (Codex 23.12): read after the retry — a finding it gave back is no chat's any more.
    const rows = reportRows(report).filter(ofReport).toReversed()
    const placed = await split(hqAwaitingChat(rows))
    const { actions, handled, minorLeft } = planHqReportFix({
      now,
      findings: rows,
      autonomy,
      today: todaysChats(now),
      settled,
      unstarted: unstarted.ids,
      outsideMr: new Set(placed.outside.keys()),
      unclearMr: placed.unclear
    })
    const startFailedRows = holdingReport(unstarted.list, rows)
    if (dryRun) {
      return {
        dryRun,
        actions,
        handled,
        minorLeft,
        partial,
        startFailed: startFailedRows,
        problems: unstarted.problems
      }
    }
    return {
      dryRun,
      actions: await carryAll(hqPath, actions, rows, placed, now, true),
      handled,
      minorLeft,
      partial,
      startFailed: startFailedRows,
      problems: unstarted.problems
    }
  }

  const runOnce = async (options: HqRouteOptions): Promise<HqRouteResult> => {
    const dryRun = options.dryRun === true
    const hqPath = deps.hqPath()
    if (!hqPath) {
      return { dryRun, actions: [], problems: ['No HQ folder is set.'] }
    }
    if (!deps.enabled()) {
      return { dryRun, actions: [], problems: ['The HQ+ journal is off.'] }
    }
    if (options.report) {
      return runReport(hqPath, options.report, dryRun)
    }
    const routing = parseHqRouting(await deps.readText(join(hqPath, HQ_ROUTING_FILE)))
    if (routing.findings.length === 0) {
      return { dryRun, actions: [], problems: routing.problems }
    }
    const autonomy = await readAutonomy(join(hqPath, HQ_AUTONOMY_FILE))
    const now = deps.now()
    const split = openMrSplitter(hqPath, autonomy, dryRun)
    const unstarted = await startFailed(now, dryRun, autonomy, split, hqPath)
    const problems = [...routing.problems, ...unstarted.problems]
    const open = deps.pulse.list({
      kind: HQ_JOURNAL_KIND.reviewFinding,
      needs: 'agent:new',
      status: 'open',
      limit: HQ_JOURNAL_MAX_LIMIT,
      oldestFirst: true
    })
    const placed = await split(hqAwaitingChat(open))
    const actions = planHqCodexFix({
      routing,
      now,
      findings: open,
      autonomy,
      today: todaysChats(now),
      freePercent: deps.freePercent(),
      manual: options.manual === true,
      since: options.since,
      rounds: hqFixRounds(
        deps.pulse.list({ kind: HQ_JOURNAL_KIND.reviewFinding, limit: HQ_JOURNAL_MAX_LIMIT })
      ),
      outsideMr: new Set(placed.outside.keys()),
      unclearMr: placed.unclear
    })
    if (dryRun) {
      return { dryRun, actions, startFailed: unstarted.list, problems }
    }
    const asked = new Set(hqAwaitingChat(open).map((row) => row.id))
    const settled = hqSettledUnclearMrCards(ownerCards(), (id) => {
      if (asked.has(id)) {
        return !placed.unclear.has(id)
      }
      const row = deps.pulse.getEntry?.(id)
      return row ? hqAwaitingChat([row]).length === 0 : false
    })
    if (settled.length > 0) {
      deps.pulse.record(settled)
    }
    const done = await carryAll(hqPath, actions, open, placed, now, options.manual === true)
    return { dryRun, actions: done, startFailed: unstarted.list, problems }
  }

  const run = (
    options: HqRouteOptions = {},
    pressedAt: number = deps.now()
  ): Promise<HqRouteResult> => {
    // Why: the timer and a manual run must not open two chats for one project.
    if (!running) {
      const pass = runOnce(options).finally(() => {
        running = null
      })
      running = pass
      const { report } = options
      return report && !options.dryRun
        ? pass.then((result) => confirmStarts(report, result, pressedAt))
        : pass
    }
    if (options.dryRun) {
      return runOnce(options)
    }
    // Why: «Fix now» answers about its own report, not with the timer's result.
    return options.report ? running.then(() => run(options, pressedAt)) : running
  }

  return { run: (options) => run(options) }
}

let provided: HqRoutingService | null = null

export function provideHqRouting(service: HqRoutingService | null): void {
  provided = service
}

export function getHqRouting(): HqRoutingService | null {
  return provided
}
