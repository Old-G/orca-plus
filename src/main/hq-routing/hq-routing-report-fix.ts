// Custom build (hq-fix-now-p1-only): which findings of one Codex report «Fix now» hands to fixing chats.
import { hqCodexFixFor, type HqAutonomyConfig } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import type { HqRouteAction, HqRouteHandled } from '../../shared/hq-routing'
import { hqCodexFixAddress, hqFindingLevel, hqLeftToFixer } from './hq-routing-codex-fix'

/**
 * Custom build (hq-fix-now-p1-only): «Fix now» on a report — every P0/P1 finding no chat took yet goes,
 * whatever the rules' levels and hour say. One chat per project: today's fixing chat takes more, a
 * level-0 project asks first. A taken finding is reported as handled, with the commit it was closed with
 * when there is one. Why (owner 09.12, replaces hq-fix-now-all): «Fix now» fixes only critical bugs; minor
 * ones (P2/P3, or no level) are fixed only when the owner asks for them in a chat — a report of 11 P1 and
 * 74 minor opened up to 12 chats and burnt the limit on trifles. They are only counted, as `minorLeft`.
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
}): { actions: HqRouteAction[]; handled: HqRouteHandled[]; minorLeft: number } {
  const handled: HqRouteHandled[] = []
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
      continue
    }
    const level = hqFindingLevel(finding)
    const serious = level !== null && level <= 1
    if (taken) {
      // Why (Codex 09.12): a minor one an older build took is not listed as a handled P0/P1.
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
    const base = { project, workspace, findings: ids, level }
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
