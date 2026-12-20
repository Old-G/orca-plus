// Custom build (hq-fix-now-p1-only, hq-fix-p2): which findings of one Codex report «Fix now» hands to fixing chats.
import { hqCodexFixFor, hqCodexFixSkipped, type HqAutonomyConfig } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import { HQ_FIX_MAX_LEVEL, type HqRouteAction, type HqRouteHandled } from '../../shared/hq-routing'
import { hqBySeverity, hqCodexFixAddress, hqFindingLevel } from './hq-routing-codex-fix'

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
}): { actions: HqRouteAction[]; handled: HqRouteHandled[]; minorLeft: number } {
  const handled: HqRouteHandled[] = []
  let minorLeft = 0
  const byProject = new Map<string, { workspace: string; ids: string[] }>()
  for (const finding of input.findings) {
    // Why (codex-fix-skip): Fixer fixes this project; a card or chat from here would be the second fixer.
    if (!finding.project || hqCodexFixSkipped(input.autonomy, finding.project)) {
      continue
    }
    const level = hqFindingLevel(finding)
    // Why (Codex 20.12): a P2 journaled before 20.12 is a done note; a chat it went to could not be retried.
    const legacyNote =
      level === HQ_FIX_MAX_LEVEL && finding.status === 'done' && finding.needs === 'nobody'
    const serious = level !== null && level <= HQ_FIX_MAX_LEVEL && !legacyNote
    if (finding.address !== null || input.settled.has(finding.id)) {
      // Why (Codex 09.12): a minor one an older build took is not listed as handled.
      // Why (owner 11.12): a chat that never started is not handling it; the start retry reports it.
      if (!serious || (input.unstarted?.has(finding.id) && !input.settled.has(finding.id))) {
        continue
      }
      handled.push({
        project: finding.project,
        title: finding.title,
        address: finding.address,
        commit: input.settled.get(finding.id) ?? null
      })
      continue
    }
    if (!serious) {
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
  return { actions, handled, minorLeft }
}
