// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqChatItem } from '../hq/hq-chat-list'

vi.mock('../hq/HqChatAvatar', () => ({ useHqChatTitle: () => 'Fix the template' }))
vi.mock('./use-hq-plus-chat-chip', () => ({
  useHqPlusChatChip: () => ({ chip: null, waitingFor: null, live: false })
}))
vi.mock('./HqPlusCloseChat', () => ({ HqPlusCloseChat: () => null }))

import { HqPlusChatRow } from './HqPlusChatRow'
import { HqPlusRowRevealContext } from './hq-plus-row-reveal'

const item = {
  key: 'chat-1',
  kind: 'chat',
  group: 'quiet',
  projectName: 'acme',
  repoId: 'r1',
  sortAt: 0,
  placedAt: 0,
  card: null
} as unknown as HqChatItem

const scroll = vi.fn()
// The list's memory of the row it scrolled to (HqPlusSide keeps it in a ref).
const listReveal: { current: string | null } = { current: null }
beforeEach(() => {
  scroll.mockClear()
  Element.prototype.scrollIntoView = scroll
})
afterEach(cleanup)

function row(picked: boolean, onPick = vi.fn()): React.JSX.Element {
  return (
    <HqPlusChatRow
      item={item}
      picked={picked}
      now={0}
      tile={{ letters: 'AC', color: null }}
      closer={null}
      onPick={onPick}
    />
  )
}

describe('HqPlusChatRow follows the chat open on the right (13.11)', () => {
  it('scrolls to and glows once when the chat is opened from elsewhere', () => {
    const { rerender } = render(row(false))
    rerender(row(true))
    const button = screen.getByRole('button', { current: true })
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    expect(button.dataset.flash).toBe('true')
  })

  it('only marks the row the owner clicked', () => {
    const onPick = vi.fn()
    const { rerender } = render(row(false, onPick))
    fireEvent.click(screen.getByRole('button'))
    rerender(row(true, onPick))
    expect(onPick).toHaveBeenCalledOnce()
    expect(scroll).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { current: true }).dataset.flash).toBeUndefined()
  })

  it('a row drawn already picked comes into view without the glow', () => {
    render(row(true))
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
    expect(screen.getByRole('button', { current: true }).dataset.flash).toBeUndefined()
  })

  it('the same picked row remounted by a regroup leaves the list where it was (T6)', () => {
    listReveal.current = null
    const inList = (key: string): React.JSX.Element => (
      <HqPlusRowRevealContext.Provider value={listReveal}>
        <div key={key}>{row(true)}</div>
      </HqPlusRowRevealContext.Provider>
    )
    const { rerender } = render(inList('quiet'))
    expect(scroll).toHaveBeenCalledOnce()
    rerender(inList('working'))
    expect(scroll).toHaveBeenCalledOnce()
  })

  it('dev StrictMode’s effect replay is not a new pick: no second scroll, no glow (T6)', () => {
    listReveal.current = null
    const inList = (key: string): React.JSX.Element => (
      <StrictMode>
        <HqPlusRowRevealContext.Provider value={listReveal}>
          <div key={key}>{row(true)}</div>
        </HqPlusRowRevealContext.Provider>
      </StrictMode>
    )
    const { rerender } = render(inList('quiet'))
    expect(scroll).toHaveBeenCalledOnce()
    rerender(inList('working'))
    expect(scroll).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { current: true }).dataset.flash).toBeUndefined()
  })
})

describe('HqPlusChatRow shows the chat role in «By work» (hq-chat-roles)', () => {
  it('puts the role tag before the title and no tag for a chat without a role', () => {
    const { rerender, container } = render(
      <HqPlusChatRow
        item={item}
        picked={false}
        now={0}
        tile={{ letters: 'AC', color: null }}
        closer={null}
        onPick={vi.fn()}
        role="review"
      />
    )
    const tag = container.querySelector('.hqp-role')
    expect(tag?.textContent).toBe('REVIEW')
    expect(tag?.getAttribute('data-role')).toBe('review')
    expect(container.querySelector('.hqp-pc-tt')?.textContent).toBe('REVIEWFix the template')
    rerender(row(false))
    expect(container.querySelector('.hqp-role')).toBeNull()
  })
})
