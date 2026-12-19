import { markdownCodeFenceRanges } from '../../shared/markdown/markdown-html-comment-guard'
import { hqReportStatus } from './hq-report-status'

const CAN_CLOSE_LINE = /^[^\p{L}]*Чат можно закрывать[^\p{L}]*$/u
const KEEP_OPEN = /не закрывай/iu
/** Why: a question to the owner sits at the end of a reply, before its closing lines. */
const LAST_WORDS_LINES = 8
// Why (Codex 07.12): «Выкатить сейчас? Могу сегодня.» asks too — a «?» ending a sentence, not a URL's «?q=».
const ENDS_ASKING = /\?[*_`)»"'.]*(?:\s|$)/u
// Why: the owner's choices are written «… : a / b?», «а / б / в» — one letter, spaced slashes.
const OFFERS_CHOICE = /(?<![\p{L}\p{N}])\p{L}\s+\/\s+\p{L}(?![\p{L}\p{N}])/u

/** Custom build (hq-smart-close, 07.12): the reply keeps its chat open — «Не закрывай» anywhere, or a question
 *  or an «a / b» choice in its last lines: it waits for the owner's answer, whatever line follows it. */
export function hqKeepsOpen(text: string | null | undefined): boolean {
  const body = text ?? ''
  if (KEEP_OPEN.test(body) || hqReportStatus(body) === 'waiting') {
    return true
  }
  // Why (Codex 07.12): code in a fence (`return a / b`) is no question to the owner. The Markdown parser finds
  // the fences (Codex 07.12, r2): ```x``` opening a line is an inline span, and the question after it stays.
  let prose = ''
  let from = 0
  for (const [start, end] of markdownCodeFenceRanges(body)) {
    prose += `${body.slice(from, start)}\n`
    from = end
  }
  prose += body.slice(from)
  const lines = prose
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-LAST_WORDS_LINES)
  return lines.some((line) => ENDS_ASKING.test(line) || OFFERS_CHOICE.test(line))
}

// Why upper case: the report format; «blocked by CI» in prose is no status. Any line, with a row id or a list mark.
const WAITS_LINE =
  /^[\s*_>#-]*(?:\S*\d\S*\s*[:·-]?\s*)?[*_]*(?:NEEDS DECISION|BLOCKED)(?![\p{L}\p{N}])/mu

/** Custom build (owner 19.12): a reply with a BLOCKED / NEEDS DECISION line waits for its Lead or the owner —
 *  it outranks a closing «Чат можно закрывать»; the chat's next turn (the answer came) decides anew. */
export function hqSaysWaiting(text: string | null | undefined): boolean {
  return WAITS_LINE.test(text ?? '')
}

/** The reply's last line says the chat can close, and nothing in it asks to keep it open. */
export function hqSaysCanClose(text: string | null | undefined): boolean {
  const body = text ?? ''
  const last = body.split('\n').findLast((line) => line.trim() !== '') ?? ''
  return CAN_CLOSE_LINE.test(last.trim()) && !hqKeepsOpen(body) && !hqSaysWaiting(body)
}
