import { expect, test } from 'vitest'
import { OgeStore } from '../../store/oge-store'
import { checkResult } from './check-result'
import { proofPart } from './part'
import { readWorkBrief } from './work-brief'
import { checkRow, reportRow, workProof } from './work-evidence'

const plan = (...rows: string[]): string =>
  [
    '# One',
    '',
    'Lead chat: chat/lead-one (11111111)',
    '',
    '| # | Task | Status | Budget $ | Check |',
    '|---|---|---|---|---|',
    ...rows
  ].join('\n')

test.each([
  ['PASS A1', true],
  ['Check: exit 0', true],
  ['check/oge.sh gave PASS', true],
  ['Check PASS, 4 passed', true],
  ['Check: exit 1', false],
  ['Check: PASS, later Check: RED', false],
  ['PASS A2', null],
  ['Check is green', null],
  ['DEV-1 moved to check, OK', null],
  ['waiting until Check gives PASS', null],
  ['installed it, else Check is RED', null],
  ["Check: `grep -c '^PASS' some-long-log-file.txt`", null],
  ['A2: all well, Check A2 PASS', null],
  ['A2 is closed (Check PASS, a note is left)', null],
  ['A2 is closed. Check PASS', true],
  ['after A2: check.sh A1 PASS', true]
])('what %s says of A1', (line, passed) => {
  expect(checkResult(line, 'A1', ['A1', 'A2'])?.passed ?? null).toBe(passed)
})

test('rows are known by any id a lead gives them, service rows aside', () => {
  const brief = readWorkBrief(
    plan(
      '| 7 | First | DONE | 1 | x |',
      '| T1 (DEV-1) | Second | doing | 1 | x |',
      '| T3+ | Third | DONE | 1 | x |',
      '| retro | Lessons | DONE | 1 | x |'
    )
  )
  expect(brief.rows.map((row) => [row.id, row.done])).toEqual([
    ['7', true],
    ['T1', false],
    ['T3+', true]
  ])
})

test('a word and a result of one row never overwrite each other', () => {
  const store = new OgeStore(':memory:', [proofPart])
  try {
    const tx = store.as('test')
    const word = { claim: 'DONE', chat: 'a', source: 'one.md', at: 1 }
    const check = { command: null, source: 'one/A1.md:3', by: 'A1.md', at: 2 }
    expect(workProof(tx, 'W1')).toEqual({ state: 'none', rows: [] })
    reportRow(tx, 'W1', 'A1', word)
    reportRow(tx, 'W1', 'A2', word)
    checkRow(tx, 'W1', 'A1', { ...check, result: { passed: true, output: 'PASS A1' } })
    expect(workProof(tx, 'W1')).toMatchObject({
      state: 'reported',
      rows: [
        { row: 'A1', reported: 'DONE', check: { passed: true, output: 'PASS A1' } },
        { row: 'A2', reported: 'DONE', check: null }
      ]
    })
    expect(() =>
      checkRow(tx, 'W1', 'A2', { ...check, result: { passed: true, output: ' ' } })
    ).toThrow('only a word')
    checkRow(tx, 'W1', 'A2', { ...check, result: { passed: true, output: 'PASS A2' } })
    expect(workProof(tx, 'W1').state).toBe('checked')
    reportRow(tx, 'W1', 'A2', { ...word, claim: null })
    expect(workProof(tx, 'W1').rows[1]).toMatchObject({ reported: null, check: { passed: true } })
  } finally {
    store.close()
  }
})
