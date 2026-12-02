// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  startHqEmptyChat: vi.fn((): unknown => ({ ok: true })),
  toastError: vi.fn()
}))
vi.mock('../hq/hq-ask-chat', () => ({ startHqEmptyChat: h.startHqEmptyChat }))
vi.mock('sonner', () => ({ toast: { error: h.toastError } }))

import { HqPlusHqChatButton } from './HqPlusHqChatButton'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('has no button without an HQ path', () => {
  render(<HqPlusHqChatButton hqPath={null} hqWorktreeId="wt-hq" />)
  expect(screen.queryByRole('button', { name: 'HQ' })).toBeNull()
})

it('starts an empty chat in the HQ worktree, with the same look as «+ Chat»', () => {
  render(<HqPlusHqChatButton hqPath="/acme/hq" hqWorktreeId="wt-hq" />)
  const button = screen.getByRole('button', { name: 'HQ' })
  expect(button).toHaveClass('hqp-pill', 'hqp-newchat-btn')
  fireEvent.click(button)
  expect(h.startHqEmptyChat).toHaveBeenCalledWith('wt-hq')
  expect(h.toastError).not.toHaveBeenCalled()
})

it('says so when the HQ workspace is not open, and starts nothing', () => {
  render(<HqPlusHqChatButton hqPath="/acme/hq" hqWorktreeId={null} />)
  fireEvent.click(screen.getByRole('button', { name: 'HQ' }))
  expect(h.startHqEmptyChat).not.toHaveBeenCalled()
  expect(h.toastError).toHaveBeenCalledTimes(1)
})

it('shows the reason a launch was refused', () => {
  h.startHqEmptyChat.mockReturnValueOnce({ ok: false, message: 'no Claude' })
  render(<HqPlusHqChatButton hqPath="/acme/hq" hqWorktreeId="wt-hq" />)
  fireEvent.click(screen.getByRole('button', { name: 'HQ' }))
  expect(h.toastError).toHaveBeenCalledWith('no Claude')
})
