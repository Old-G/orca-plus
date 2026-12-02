// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { hqPlusFindText, hqPlusRevealSnippet } from './hq-plus-reveal'

describe('Activity → the message in its chat (hq-board-fold)', () => {
  it('looks for what was said, without the chat and the author', () => {
    expect(hqPlusRevealSnippet('ушло: Invoice chat · Ann: please fix the March invoice…')).toBe(
      'please fix the march invoice'
    )
    expect(hqPlusRevealSnippet('ушло: Invoice chat · ok')).toBeNull()
    // a sent message's own words are searched as they are
    expect(hqPlusRevealSnippet('Note: the invoice is ready', true)).toBe(
      'note: the invoice is ready'
    )
  })

  it('finds the deepest element holding the words', () => {
    document.body.innerHTML =
      '<div class="pane"><div><p>hello</p><div class="msg"><p>Please   fix the <b>March</b> invoice today</p></div></div></div>'
    const found = hqPlusFindText(document.body, 'please fix the march invoice')
    expect(found?.tagName).toBe('P')
    expect(found?.textContent).toContain('today')
    expect(hqPlusFindText(document.body, 'nothing like this')).toBeNull()
  })
})
