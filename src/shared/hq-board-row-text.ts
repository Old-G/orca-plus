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

const startOf = (text: string): string =>
  leadSummaryText(text)
    .replace(/[^\p{L}\p{N}]/gu, '')
    .slice(0, 40)

/** `latest` is a cut preview but always current; `reply` is whole but is read again only now and then. */
function wholeAnswer(latest: string | null | undefined, reply: string | null): string {
  return reply && (!latest || startOf(reply).startsWith(startOf(latest))) ? reply : (latest ?? '')
}

export function hqBoardRowText({
  lead,
  leadSummary,
  latest,
  reply,
  waitsOn,
  waitingFor
}: {
  lead: boolean
  leadSummary: LeadSummary | undefined
  /** The newest answer's preview; that answer is the summary itself while `leadSummary` is absent. */
  latest: string | null | undefined
  /** The answer last read whole from the chat, maybe an older one. */
  reply: string | null
  /** The recorded waiting. */
  waitsOn: { who: string | null; title: string } | null
  /** What the chat's last words say it waits for. */
  waitingFor: string | null
}): HqBoardRowText {
  const newer = lead ? leadSummary?.newer : undefined
  const newest = newer ? wholeAnswer(newer.text, reply) : ''
  // The chat's last words can ask to stay open without saying for what; their reader then says «waiting».
  const said = waitingFor === 'waiting' ? '' : (waitingFor ?? '')
  return {
    summary: (lead && leadSummaryText(leadSummary?.text ?? wholeAnswer(latest, reply))) || null,
    newer: newer ? { at: newer.at, text: leadSummaryText(newest) || newest.trim() } : null,
    wait: waitsOn || waitingFor ? { who: waitsOn?.who || null, text: waitsOn?.title || said } : null
  }
}
