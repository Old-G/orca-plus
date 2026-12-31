// Custom build (hq-fix-now-p1-only, hq-fix-p2): which findings of one Codex report «Fix now» hands to fixing chats.
import { hqCodexFixFor, type HqAutonomyConfig } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { HQ_FIX_MAX_LEVEL, type HqRouteAction, type HqRouteHandled } from '../../shared/hq-routing'
import {
  hqBySeverity,
  hqCodexFixAddress,
  hqFindingLevel,
  hqLeftToFixer
} from './hq-routing-codex-fix'
import { hqUnclearMrActions } from './hq-routing-unclear-mr'

/**
 * Custom build (hq-fix-now-p1-only, hq-fix-p2): «Fix now» on a report — every P0–P2 finding no chat took yet
 * goes, P2 after P0/P1, whatever the rules' levels and hour say. One chat per project: today's fixing chat
 * takes more, a level-0 project asks first. A taken finding is reported as handled, with the commit it was
 * closed with when there is one. Why (owner 20.12, replaces 09.12 «P0/P1 only»): P2 are fixed too — the
 * review prompt keeps them few (Trigger/Harm, at most 5); P3 and unlevelled are only counted, as `minorLeft`.
 */
export function planHqReportFix(input: {
  now: number
  /** The report's review.finding rows, oldest first. */
  findings: readonly HqJournalEntry[]
  autonomy: HqAutonomyConfig
  today: ReadonlyMap<string, { sessionId: string; address: string }>
  /** Commits named when a chat settled a finding, by finding id; null when it named none. */
  settled: ReadonlyMap<string, string | null>
  /** Custom build (hq-fix-start-retry): findings whose fixing chat never started — not handled, the retry has them. */
  unstarted?: ReadonlySet<string>
  /** Custom build (codex-fix-skip, owner 20.12): findings of a codex_fix_skip project in no open MR. */
  outsideMr?: ReadonlySet<string>
  /** Custom build (codex-fix-skip, owner 23.12): findings nobody can place, with why — they keep the report open. */
  unclearMr?: ReadonlyMap<string, string>
}): { actions: HqRouteAction[]; handled: HqRouteHandled[]; minorLeft: number } {
  const handled: HqRouteHandled[] = []
  const leftToFixer: HqJournalEntry[] = []
  let minorLeft = 0
  const byProject = new Map<string, { workspace: string; ids: string[] }>()
  for (const finding of input.findings) {
    if (!finding.project) {
      continue
    }
    const taken = finding.address !== null || input.settled.has(finding.id)
    // Why (codex-fix-skip): Fixer fixes this open MR; a card or chat from here would be the second fixer.
    // Why taken first (Codex 20.12): a chat already took it outside an MR; Fix now still reports it handled.
    if (!taken && hqLeftToFixer(input.autonomy, finding, input.outsideMr)) {
      if ((hqFindingLevel(finding) ?? 9) <= HQ_FIX_MAX_LEVEL) {
        leftToFixer.push(finding)
      }
      continue
    }
    const level = hqFindingLevel(finding)
    const serious = level !== null && level <= HQ_FIX_MAX_LEVEL
    // Why (Codex 20.12): a P2 journaled before 20.12 is a done note; a new chat for it could not be retried.
    const legacyNote =
      level === HQ_FIX_MAX_LEVEL && finding.status === 'done' && finding.needs === 'nobody'
    if (taken) {
      // Why (Codex 09.12): a minor one an older build took is not listed as handled.
      // Why (owner 11.12): a chat that never started is not handling it; the start retry reports it.
      if (!serious || (input.unstarted?.has(finding.id) && !input.settled.has(finding.id))) {
        continue
      }
      const today = input.today.get(finding.project)
      const holds =
        finding.status === 'open' &&
        !input.settled.has(finding.id) &&
        today?.address === finding.address
      handled.push({
        project: finding.project,
        title: finding.title,
        address: finding.address,
        commit: input.settled.get(finding.id) ?? null,
        ...(today && holds ? { sessionId: today.sessionId } : {})
      })
      continue
    }
    if (!serious || legacyNote) {
      minorLeft += 1
      continue
    }
    const group = byProject.get(finding.project) ?? { workspace: finding.workspace, ids: [] }
    group.ids.push(finding.id)
    byProject.set(finding.project, group)
  }
  const actions = [...byProject].map(([project, { workspace, ids }]): HqRouteAction => {
    const { level, note, refused } = hqCodexFixFor(input.autonomy, project)
    const base = { project, workspace, findings: hqBySeverity(input.findings, ids), level }
    const today = input.today.get(project)
    if (level === 0) {
      return { ...base, kind: 'suggest', address: null, sessionId: null, note, refused }
    }
    return today
      ? { ...base, kind: 'continue', ...today, note: null }
      : {
          ...base,
          kind: 'open',
          address: hqCodexFixAddress(project, input.now),
          sessionId: null,
          note: null
        }
  })
  const unclear = hqUnclearMrActions(input.autonomy, leftToFixer, input.unclearMr)
  return { actions: [...actions, ...unclear], handled, minorLeft }
}
