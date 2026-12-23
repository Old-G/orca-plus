// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HqPlusChatStarting } from './HqPlusChatStarting'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('a chat that never appears stops saying it is starting', () => {
  const openAgain = vi.fn()
  render(<HqPlusChatStarting onOpenAgain={openAgain} />)
  act(() => vi.advanceTimersByTime(9_000))
  expect(screen.queryByText('The chat is starting…')).not.toBeNull()
  act(() => vi.advanceTimersByTime(1_000))
  expect(screen.queryByText('The chat is starting…')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Open again' }))
  expect(openAgain).toHaveBeenCalledTimes(1)
  // The second try has an end of its own.
  act(() => vi.advanceTimersByTime(10_000))
  expect(screen.queryByRole('button', { name: 'Open again' })).not.toBeNull()
})
