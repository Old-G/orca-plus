// Custom build (hq-fix-now-all, hq-fix-now-p1-only): «Fix now» under a Codex report — its P0/P1 findings
// go to fixing chats; the card keeps the result line.
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { HQ_FIX_NOW_DONE_PREFIX, hqFixNowSummary } from '../../../../../shared/hq-fix-now'
import { hqResultField } from '../../../../../shared/hq-plus-rpc-readers'
import { type HqPlusResult, hqPlusReportOf, markHqPlusDone } from './hq-plus-actions'
import { hqPlusCall } from './use-hq-plus-data'

const FIX_WINDOW_MS = 36 * 60 * 60_000

/** «Fix now»: every P0/P1 finding of the report no chat has yet gets one, now; minor ones only on request.
 *  Custom build (hq-fix-now-all, hq-fix-now-p1-only): the card keeps the result line, never a bare «nothing opened». */
export async function runHqPlusCodexFix(
  card: HqPlusCard,
  hqPath: string | null
): Promise<HqPlusResult> {
  const report = hqPlusReportOf(card)?.path ?? null
  // Why (Codex 09.12): a host without `minorLeft` would open chats for minor findings too; a dry run asks first.
  const probe = report
    ? await hqPlusCall('hq.route', { report, ...(hqPath ? { callerCwd: hqPath } : {}) })
    : null
  // Why (Codex 09.12 r2): no answer means no proof the host takes P0/P1 only, so nothing is started.
  if (probe && !probe.ok) {
    return probe
  }
  const problems = probe ? hqResultField(probe.result, 'problems') : null
  if (Array.isArray(problems) && problems.length > 0) {
    return { ok: false, message: problems.map(String).join(' ') }
  }
  if (probe && typeof hqResultField(probe.result, 'minorLeft') !== 'number') {
    return {
      ok: false,
      message:
        'This Orca+ host is older and would fix minor findings too — update it, then press Fix now again.'
    }
  }
  // Why: an older host drops `report`; `since` keeps its routing to this report's window.
  const ran = await hqPlusCall('hq.route', {
    run: true,
    now: true,
    since: (card.inbox?.createdAt ?? card.at) - FIX_WINDOW_MS,
    ...(report ? { report } : {}),
    ...(hqPath ? { callerCwd: hqPath } : {})
  })
  if (!ran.ok) {
    return ran
  }
  const actions = hqResultField(ran.result, 'actions')
  const handled = hqResultField(ran.result, 'handled')
  const minorLeft = hqResultField(ran.result, 'minorLeft')
  const summary = hqFixNowSummary({
    actions: Array.isArray(actions) ? actions : [],
    handled: Array.isArray(handled) ? handled : [],
    minorLeft: typeof minorLeft === 'number' ? minorLeft : 0,
    partial: hqResultField(ran.result, 'partial') === true
  })
  // Why: only a report-aware host answers with `handled`; an older one routed by time, not this report.
  if (report && !Array.isArray(handled)) {
    return {
      ok: false,
      message: `${summary.text}. This Orca+ host is older and fixed by time, not by this report — update it, then press Fix now again.`
    }
  }
  // Why: closing the report would hide findings no chat took up — a project waiting or not started.
  return summary.ok && summary.complete
    ? markHqPlusDone(card, `${HQ_FIX_NOW_DONE_PREFIX}${summary.text}`)
    : { ok: false, message: summary.text }
}
