// Custom build (codex-fix-skip, owner 23.12): which findings of a codex_fix_skip project a fixing chat takes —
// one rule for the evening pass, «Fix now» and the start retry — and the card for those nobody can place.
import { hqCodexFixSkipped, type HqAutonomyConfig } from '../../shared/hq-autonomy'
import type { HqJournalEntry, HqJournalInput } from '../../shared/hq-journal'
import { HQ_ROUTING_KIND, HQ_ROUTING_SOURCE, type HqRouteAction } from '../../shared/hq-routing'
import { journalEntryAsInput } from '../hq-journal/hq-journal-adapters'
import type { HqFindingOnMr, HqFindingOpenMrCheck } from './hq-finding-open-mr'
import { hqLocalDay } from './hq-routing-codex-fix'
import { mapAtMost, orAfter } from './hq-routing-pool'

const OPEN_MR_TIMEOUT_MS = 60_000
const REPOS_AT_ONCE = 3
const UNCLEAR_KEY = 'routing:codex-unclear-mr:'

export type HqOpenMrSplit = {
  /** Outside every open MR: a fixing chat's, with the commits behind each. */
  outside: Map<string, Pick<HqFindingOnMr, 'commits' | 'unlanded' | 'main'>>
  /** Not known, with why: no chat (two would fix one MR), but the owner sees it. */
  unclear: Map<string, string>
}

/** Splits the codex_fix_skip projects' findings; one in neither map is in an open MR — Fixer's. */
export async function splitHqFindingsByOpenMr(
  deps: {
    check: HqFindingOpenMrCheck
    repoPathOf: (project: string) => Promise<string | null>
    commitsOf: (finding: HqJournalEntry) => Promise<string[]>
  },
  findings: readonly HqJournalEntry[],
  autonomy: HqAutonomyConfig
): Promise<HqOpenMrSplit> {
  const { check } = deps
  const outside: HqOpenMrSplit['outside'] = new Map()
  const unclear: HqOpenMrSplit['unclear'] = new Map()
  const byProject = new Map<string, HqJournalEntry[]>()
  for (const finding of findings) {
    if (finding.project && hqCodexFixSkipped(autonomy, finding.project)) {
      byProject.set(finding.project, [...(byProject.get(finding.project) ?? []), finding])
    }
  }
  const one = async (project: string, rows: HqJournalEntry[]): Promise<void> => {
    const repoPath = await deps.repoPathOf(project)
    if (!repoPath) {
      rows.forEach((row) => unclear.set(row.id, `project ${project} is not open in Orca`))
      return
    }
    // Why: a hung remote must not hold the pass for every project; the deadline is the repo's, not each finding's.
    const deadline = Date.now() + OPEN_MR_TIMEOUT_MS
    for (const row of rows) {
      const left = deadline - Date.now()
      const work = () =>
        deps
          .commitsOf(row)
          .then((commits) => check(repoPath, { body: row.body, commits }))
          .catch(() => null)
      const answer = left > 0 ? await orAfter(work(), left, () => null) : null
      if (answer?.onMr === false) {
        outside.set(row.id, answer)
      } else if (answer?.onMr !== true) {
        unclear.set(row.id, answer?.why ?? 'git or the provider did not answer in time')
      }
    }
  }
  await mapAtMost([...byProject], REPOS_AT_ONCE, ([project, rows]) => one(project, rows))
  return { outside, unclear }
}

/** The day's card for findings that wait unplaced; null when a card already names them all. */
export function hqUnclearMrCard(
  action: HqRouteAction,
  rows: readonly HqJournalEntry[],
  now: number
): HqJournalInput | null {
  const day = `${UNCLEAR_KEY}${action.project}:${hqLocalDay(now)}`
  const named = new Set(
    rows
      .filter(
        (row) =>
          row.dedupeKey?.startsWith(day) ||
          (row.status === 'open' && row.dedupeKey?.startsWith(`${UNCLEAR_KEY}${action.project}:`))
      )
      .flatMap((row) => (row.body ?? '').split('\n'))
  )
  const ids = action.findings.filter((id) => !named.has(id))
  if (ids.length === 0) {
    return null
  }
  return {
    workspace: action.workspace,
    kind: HQ_ROUTING_KIND.action,
    project: action.project,
    address: null,
    sessionId: null,
    personId: null,
    title: `Codex: ${ids.length} ${ids.length === 1 ? 'finding' : 'findings'} in ${action.project} without a fixing chat — ${action.note}`,
    body: ids.join('\n'),
    needs: 'owner:decide',
    status: 'open',
    replyTo: null,
    refKind: null,
    refId: null,
    source: HQ_ROUTING_SOURCE,
    dedupeKey: `${day}:${ids[0]}`
  }
}

/** Cards whose findings all got placed or settled since: they close by themselves. */
export function hqSettledUnclearMrCards(
  rows: readonly HqJournalEntry[],
  isSettled: (findingId: string) => boolean
): HqJournalInput[] {
  return rows
    .filter(
      (row) =>
        row.status === 'open' &&
        row.dedupeKey?.startsWith(UNCLEAR_KEY) &&
        (row.body ?? '').split('\n').every(isSettled)
    )
    .map((row) => journalEntryAsInput(row, { status: 'done' }))
}

/** Findings a fixing chat could still take. */
export function hqAwaitingChat(findings: readonly HqJournalEntry[]): HqJournalEntry[] {
  return findings.filter((row) => row.address === null && row.status === 'open')
}
