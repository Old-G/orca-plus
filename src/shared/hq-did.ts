// Why its own file: the chat journal's reader thread loads it, and must not carry hq-status-line's clocks.
import { leadSummaryBlock } from './agent-session/requests/lead-summary-pin'
import { CAN_CLOSE_LINE, KEEP_OPEN_ANY } from './hq-closing-words'
import { markdownCodeFenceRanges } from './markdown/markdown-html-comment-guard'

/** The answer's lines in its own words: no code blocks and no quotes. */
export function ownLines(text: string): string[] {
  let prose = ''
  let from = 0
  for (const [start, end] of markdownCodeFenceRanges(text)) {
    prose += `${text.slice(from, start)}\n`
    from = end
  }
  return (prose + text.slice(from))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('>'))
}

const DID_MAX = 200

/** Custom build (hq-closed-did, owner 27.12): what a closed chat did, by its answer's first line with words;
 *  null when it only says whether the chat can close. */
export function hqDid(answer: string): string | null {
  for (const raw of ownLines(answer)) {
    // Why a limit: the Markdown pass on one huge line is slow. A lead's title line comes out empty.
    const line = raw.startsWith('|') ? '' : leadSummaryBlock(raw.slice(0, 1_000))
    if (line && !CAN_CLOSE_LINE.test(line) && line.search(KEEP_OPEN_ANY) !== 0) {
      return line.length > DID_MAX ? `${line.slice(0, DID_MAX - 1)}\u2026` : line
    }
  }
  return null
}
