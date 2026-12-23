// Custom build (codex-fix-skip, owner 23.12): findings not known to be in or out of an open MR, as waiting lines of the plan.
import { type HqAutonomyConfig, hqCodexFixFor } from '../../shared/hq-autonomy'
import type { HqJournalEntry } from '../../shared/hq-journal'
import type { HqRouteAction } from '../../shared/hq-routing'

/** One waiting line per project for findings not known to be in or out of an open MR. */
export function hqUnclearMrActions(
  autonomy: HqAutonomyConfig,
  findings: readonly HqJournalEntry[],
  unclearMr: ReadonlyMap<string, string> | undefined
): HqRouteAction[] {
  const byProject = new Map<string, HqJournalEntry[]>()
  for (const finding of findings) {
    if (finding.project && unclearMr?.has(finding.id)) {
      byProject.set(finding.project, [...(byProject.get(finding.project) ?? []), finding])
    }
  }
  return [...byProject].map(([project, rows]) => ({
    kind: 'wait',
    project,
    workspace: rows[0]?.workspace ?? '',
    findings: rows.map((row) => row.id),
    level: hqCodexFixFor(autonomy, project).level,
    address: null,
    sessionId: null,
    note: `cannot tell if the code is in an open MR: ${[...new Set(rows.map((row) => unclearMr?.get(row.id)))].join('; ')}`,
    unclearMr: true
  }))
}
