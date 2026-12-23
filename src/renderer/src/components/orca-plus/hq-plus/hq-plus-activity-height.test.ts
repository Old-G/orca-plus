import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(
  join(__dirname, '../../../../../shared/hq-plus-views/hq-plus-board.css'),
  'utf8'
)

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`)
  expect(at, `rule ${selector}`).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('activity fixed height', () => {
  it('gives the open Activity block a fixed height and scrolls its list inside', () => {
    expect(rule(".hqb-fold[data-open='true'][data-fold='activity']")).toMatch(/\bheight:\s*\d+px/)
    const list = rule(".hqb-fold[data-fold='activity'] > .hqb-fold-b > .hqb-activity-list")
    expect(list).toMatch(/overflow-y:\s*(auto|scroll)/)
  })

  it('lets the block shrink only when the column is too short, never grow', () => {
    expect(rule(".hqb-fold[data-open='true'][data-fold='activity']")).toMatch(/flex:\s*0 1 auto/)
  })
})

describe('short wide window (Codex 02.12)', () => {
  it('scrolls the column when the open blocks need more than its height, so every block stays reachable', () => {
    expect(rule('.hqb-col')).toMatch(/overflow-y:\s*auto/)
  })
})
