import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, 'hq-plus-board.css'), 'utf8')

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`)
  expect(at, `rule ${selector}`).toBeGreaterThan(-1)
  return css.slice(at, css.indexOf('}', at))
}

describe('activity fixed height', () => {
  it('gives the open Activity list a fixed height and scrolls it inside', () => {
    const list = rule(".hqb-fold[data-fold='activity'] > .hqb-fold-b > .hqb-activity-list")
    expect(list).toMatch(/\bheight:\s*\d+px/)
    expect(list).toMatch(/overflow-y:\s*(auto|scroll)/)
    expect(list).toMatch(/flex:\s*none/)
  })

  it('does not let the open Activity block grow or shrink with the column', () => {
    expect(rule(".hqb-fold[data-open='true'][data-fold='activity']")).toMatch(/flex:\s*none/)
  })
})
