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
  const caller = hqPath ? { callerCwd: hqPath } : {}
  // Why (Codex 09.12): an older host would fix minor findings too; it has no `hq.fixReport` and refuses.
  // Without a report the window of time stands in, as before.
  const ran = report
    ? await hqPlusCall('hq.fixReport', { report, ...caller })
    : await hqPlusCall('hq.route', {
        run: true,
        now: true,
        since: (card.inbox?.createdAt ?? card.at) - FIX_WINDOW_MS,
        ...caller
      })
  if (!ran.ok) {
    return ran
  }
  const problems = hqResultField(ran.result, 'problems')
  if (Array.isArray(problems) && problems.length > 0) {
    return { ok: false, message: problems.map(String).join(' ') }
  }
  const actions = hqResultField(ran.result, 'actions')
  const handled = hqResultField(ran.result, 'handled')
  const minorLeft = hqResultField(ran.result, 'minorLeft')
  const startFailed = hqResultField(ran.result, 'startFailed')
  const summary = hqFixNowSummary({
    actions: Array.isArray(actions) ? actions : [],
    handled: Array.isArray(handled) ? handled : [],
    minorLeft: typeof minorLeft === 'number' ? minorLeft : 0,
    partial: hqResultField(ran.result, 'partial') === true,
    startFailed: Array.isArray(startFailed) ? startFailed : []
  })
  // Why: closing the report would hide findings no chat took up — a project waiting or not started.
  return summary.ok && summary.complete
    ? markHqPlusDone(card, `${HQ_FIX_NOW_DONE_PREFIX}${summary.text}`)
    : { ok: false, message: summary.text }
}
