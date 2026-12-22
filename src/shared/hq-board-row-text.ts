// Custom build (board-lead-row, owner 22.12): what a board row says under its columns. Plain data, so the
// phone can draw what the Mac worked out.
import { leadSummaryText, type LeadSummary } from './agent-session/requests/lead-summary-pin'

export type HqBoardRowText = {
  /** A lead's summary, on one line for the row to clamp; null on any other row. */
  summary: string | null
  /** The lead's newest answer, once it is newer than the summary. */
  newer: { at: number; text: string } | null
  /** `who` is null when no person is named: the chat may wait for its own alarm or a build; `text` can be empty. */
  wait: { who: string | null; text: string } | null
}

export function hqBoardRowText({
  lead,
  leadSummary,
  answer,
  waitsOn,
  waitingFor
}: {
  lead: boolean
  leadSummary: LeadSummary | undefined
  /** The chat's newest answer; it is the summary itself while `leadSummary` is absent. */
  answer: string | null | undefined
  /** The recorded waiting. */
  waitsOn: { who: string | null; title: string } | null
  /** What the chat's last words say it waits for. */
  waitingFor: string | null
}): HqBoardRowText {
  const newer = lead ? leadSummary?.newer : undefined
  // The chat's last words can ask to stay open without saying for what; their reader then says «waiting».
  const said = waitingFor === 'waiting' ? '' : (waitingFor ?? '')
  return {
    summary: (lead && leadSummaryText(leadSummary?.text ?? answer ?? '')) || null,
    newer: newer ? { at: newer.at, text: leadSummaryText(newer.text) } : null,
    wait: waitsOn || waitingFor ? { who: waitsOn?.who || null, text: waitsOn?.title || said } : null
  }
}
