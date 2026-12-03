// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { HqIntakeSent } from '../../../../../shared/hq-router-send-first'

const openLive = vi.fn(async () => undefined)
vi.mock('../hq/hq-open-chat-or-lead-live', () => ({
  openHqChatOrLeadLive: (...args: unknown[]) => openLive(...(args as []))
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) }
}))

import { HqPlusRouterSentActions } from './HqPlusRouterSent'
import type { HqPlusRouterCard } from './hq-plus-router'

const sent: HqIntakeSent = { chat: 'chat-ann', title: 'Ann retro', at: 1 }
const card = {
  item: { id: 'item-1' },
  intake: {
    channel: 'D1',
    ts: '1.1',
    sent,
    route: {
      alternatives: [{ sessionId: 'chat-bob', title: 'Bob work' }]
    }
  } as unknown as HqIntake
} as unknown as HqPlusRouterCard

function mount(): { closeIntake: ReturnType<typeof vi.fn> } {
  const closeIntake = vi.fn(async () => undefined)
  ;(window as unknown as { api: unknown }).api = { pulseBell: { closeIntake } }
  render(
    <HqPlusRouterSentActions
      card={card}
      sent={sent}
      busy={false}
      run={(work) => void work()}
      onOther={vi.fn(async () => undefined)}
      onPick={vi.fn()}
    />
  )
  return { closeIntake }
}

afterEach(() => {
  cleanup()
  openLive.mockClear()
})

describe('router v3 T8: a card the router sent by itself', () => {
  it('shows OK, Open chat, then Wrong chat, Other chat…, Cancel', () => {
    mount()
    const labels = screen.getAllByRole('button').map((b) => b.textContent)
    expect(labels).toEqual(['OK', 'Open chat', 'Bob work', 'Other chat…', 'Cancel'])
  })

  it('OK closes the card as the right pick: `sent` with the chat it went to', () => {
    const { closeIntake } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(closeIntake).toHaveBeenCalledWith('item-1', 'sent', 'Sent to «Ann retro»', 'chat-ann')
    expect(openLive).not.toHaveBeenCalled()
  })

  it('Open chat opens the chat it went to and leaves the card open', async () => {
    const { closeIntake } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }))
    await vi.waitFor(() => expect(openLive).toHaveBeenCalledTimes(1))
    expect(openLive).toHaveBeenCalledWith({ worktreeId: null, sessionId: 'chat-ann' }, null)
    expect(closeIntake).not.toHaveBeenCalled()
  })
})
