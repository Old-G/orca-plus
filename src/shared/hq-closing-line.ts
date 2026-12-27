import { markdownCodeFenceRanges } from './markdown/markdown-html-comment-guard'
import { CAN_CLOSE_LINE, KEEP_OPEN_WORDS } from './hq-closing-words'
import { hqReportStatus } from './hq-report-status'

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
  if (KEEP_OPEN_WORDS.test(body) || hqReportStatus(body) === 'waiting') {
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
const WAITS = /(?:NEEDS DECISION|BLOCKED)(?![\p{L}\p{N}])/gu
const WAITS_HERE = /^(?:NEEDS DECISION|BLOCKED)(?![\p{L}\p{N}])/u

// Why by hand: one regex over the whole reply retried it from every line and froze the Board for seconds.
function lineSaysWaiting(line: string): boolean {
  const start = line.search(/[^\s*_>#-]/)
  if (start === -1) {
    return false
  }
  const rest = line.slice(start)
  if (WAITS_HERE.test(rest)) {
    return true
  }
  const id = /^\S+/.exec(rest)?.[0] ?? ''
  const digit = id.search(/\d/)
  if (digit === -1) {
    return false
  }
  // The word may be glued to the id: «T3:BLOCKED».
  for (const { index } of rest.matchAll(WAITS)) {
    if (index > digit) {
      if (index < id.length) {
        return true
      }
      break
    }
  }
  const afterId = rest
    .slice(id.length)
    .trimStart()
    .replace(/^[:·-]/, '')
  return WAITS_HERE.test(afterId.trimStart().replace(/^[*_]+/, ''))
}

/** Custom build (owner 19.12): a reply with a BLOCKED / NEEDS DECISION line waits for its Lead or the owner —
 *  it outranks a closing «Чат можно закрывать»; the chat's next turn (the answer came) decides anew. */
export function hqSaysWaiting(text: string | null | undefined): boolean {
  return (text ?? '')
    .split(/[\n\r\u2028\u2029]/)
    .some((line) => /NEEDS DECISION|BLOCKED/.test(line) && lineSaysWaiting(line))
}

function endsWithCanClose(body: string): boolean {
  const last = body.split('\n').findLast((line) => line.trim() !== '') ?? ''
  return CAN_CLOSE_LINE.test(last.trim())
}

/** The reply's last line says the chat can close, and nothing in it asks to keep it open. */
export function hqSaysCanClose(text: string | null | undefined): boolean {
  const body = text ?? ''
  return endsWithCanClose(body) && !hqKeepsOpen(body) && !hqSaysWaiting(body)
}

/** Custom build (hq-plus-chat-verdict): what a whole reply says about closing its chat. `held`: its last line
 *  allows it, but the auto-close would not. */
export function hqClosingVerdict(text: string): 'canClose' | 'held' | 'none' {
  if (!endsWithCanClose(text)) {
    return 'none'
  }
  return hqSaysCanClose(text) ? 'canClose' : 'held'
}
