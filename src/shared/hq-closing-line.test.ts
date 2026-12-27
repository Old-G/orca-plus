import { expect, it } from 'vitest'
import { hqSaysWaiting } from './hq-closing-line'

// The rule before the line scan (#572); too slow for a long reply, exact on a short one.
const BEFORE =
  /^[\s*_>#-]*(?:\S*\d\S*\s*[:·-]?\s*)?[*_]*(?:NEEDS DECISION|BLOCKED)(?![\p{L}\p{N}])/mu
const PARTS = 'BLOCKED|NEEDS DECISION|NEEDS|T|3|a|я| |  |\t|\n|\n\n|\r\n|-|*|**|_|#|>|:|·|.'.split(
  '|'
)

it('reads BLOCKED and NEEDS DECISION as the old whole-text rule did', () => {
  let seed = 572
  const next = (below: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * below)
  }
  let waits = 0
  for (let round = 0; round < 60_000; round += 1) {
    const text = Array.from({ length: 1 + next(9) }, () => PARTS[next(PARTS.length)]).join('')
    // The old rule also joined an id to a mark that opens the next line: «T3\n: BLOCKED».
    if (/[\r\n]\s*[:·]/.test(text)) {
      continue
    }
    const expected = BEFORE.test(text)
    waits += Number(expected)
    if (hqSaysWaiting(text) !== expected) {
      expect.fail(`${JSON.stringify(text)} was ${expected}`)
    }
  }
  expect(waits).toBeGreaterThan(5000)
})
