import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = (name: string): string => readFileSync(join(__dirname, name), 'utf8')

describe('approve buttons visible', () => {
  it('caps a long command in the Approve block and scrolls it inside', () => {
    expect(css('../../../../../shared/hq-plus-views/hq-plus-board.css')).toMatch(
      /\.hqb-fold\[data-fold='approve'\] \.hqp-approve-host pre \{\s*max-height: 15rem;\s*overflow-y: auto;/
    )
  })

  it('approve section collapsible scroll: the body has a max-height and its own scroll', () => {
    expect(css('../../../../../shared/hq-plus-views/hq-plus-board.css')).toMatch(
      /\.hqb-fold\[data-fold='approve'\] > \.hqb-fold-b \{\s*max-height: [^;]+;\s*overflow-y: auto;/
    )
  })

  it('keeps the decision row stuck under the text', () => {
    expect(css('hq-plus-project-cards.css')).toMatch(
      /\.hqp-approve-host \[data-approval-decide='true'\] \{\s*position: sticky;\s*bottom: 0;/
    )
  })
})
