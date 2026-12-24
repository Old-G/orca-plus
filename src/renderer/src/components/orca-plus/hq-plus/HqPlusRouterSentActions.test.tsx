// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqIntake } from '../../../../../shared/hq-slack-intake'
import type { HqIntakeSent } from '../../../../../shared/hq-router-send-first'

const openLive = vi.fn(async () => 'chat')
vi.mock('../hq/hq-open-chat-or-lead-live', () => ({
  openHqRouterChat: (...args: unknown[]) => openLive(...(args as []))
}))
import { HqPlusRouterSentActions, hqPlusRouterToLine } from './HqPlusRouterSent'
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

function mount(): {
  closeIntake: ReturnType<typeof vi.fn>
  sendToChat: ReturnType<typeof vi.fn>
  onOther: ReturnType<typeof vi.fn>
} {
  const closeIntake = vi.fn(async (..._args: unknown[]) => undefined)
  const sendToChat = vi.fn(async () => true)
  const onOther = vi.fn(async () => undefined)
  ;(window as unknown as { api: unknown }).api = {
    pulseBell: { closeIntake, sendToChat }
  }
  render(
    <HqPlusRouterSentActions
      card={card}
      sent={sent}
      busy={false}
      closing={false}
      closeRefused={false}
      close={(action, resolution, chat) =>
        void closeIntake('item-1', action, resolution, chat, undefined)
      }
      run={(work) => void work()}
      onOther={onOther}
      onPick={vi.fn()}
    />
  )
  return { closeIntake, sendToChat, onOther }
}

const labels = (): (string | null)[] => screen.getAllByRole('button').map((b) => b.textContent)

afterEach(() => {
  cleanup()
  openLive.mockClear()
})

describe('router v3 T8/T9: a card the router sent by itself', () => {
  it('shows only Close and Open chat (plus the folded «Not right?»)', () => {
    mount()
    expect(labels()).toEqual(['Close', 'Open chat', 'Not right?'])
    expect(screen.getByRole('button', { name: 'Not right?' }).getAttribute('aria-expanded')).toBe(
      'false'
    )
  })

  it('Close closes the card as the right pick and sends nothing to any chat', () => {
    const { closeIntake, sendToChat, onOther } = mount()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(close.getAttribute('title')).toBe('Close the card. Nothing is sent.')
    fireEvent.click(close)
    expect(closeIntake).toHaveBeenCalledTimes(1)
    expect(closeIntake).toHaveBeenCalledWith(
      'item-1',
      'ok',
      'Sent to «Ann retro»',
      'chat-ann',
      undefined
    )
    expect(sendToChat).not.toHaveBeenCalled()
    expect(onOther).not.toHaveBeenCalled()
    expect(openLive).not.toHaveBeenCalled()
  })

  it('Withdraw and the other chats show only after «Not right?»', () => {
    const { closeIntake } = mount()
    expect(screen.queryByRole('button', { name: 'Withdraw from chat' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Not right?' }))
    expect(labels()).toEqual([
      'Close',
      'Open chat',
      'Not right?',
      'Send to «Bob work» instead',
      'Other chat…',
      'Withdraw from chat'
    ])
    const withdraw = screen.getByRole('button', { name: 'Withdraw from chat' })
    expect(withdraw.getAttribute('title')).toBe('The chat is told not to do it, or to stop')
    fireEvent.click(withdraw)
    expect(closeIntake).toHaveBeenCalledWith('item-1', 'cancelled', 'Cancelled · «Ann retro»')
  })

  it('Open chat opens the chat it went to and leaves the card open', async () => {
    const { closeIntake } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }))
    await vi.waitFor(() => expect(openLive).toHaveBeenCalledTimes(1))
    expect(openLive).toHaveBeenCalledWith('chat-ann')
    expect(closeIntake).not.toHaveBeenCalled()
  })

  it('the status line says where it went, when, and whether the chat is done', () => {
    const at = new Date(2026, 11, 4, 9, 24).getTime()
    const working = { ...card.intake, sent: { ...sent, at } } as HqIntake
    expect(hqPlusRouterToLine(working, null)).toBe('Delivered to «Ann retro» · 09:24 · working')
    const done = { ...card.intake, sent: { ...sent, at, done: { at, report: 'ok' } } } as HqIntake
    expect(hqPlusRouterToLine(done, null)).toBe('Delivered to «Ann retro» · 09:24 · done')
  })

  it('a chat that answered in the thread itself was delivered nothing', () => {
    const at = new Date(2026, 11, 4, 9, 24).getTime()
    const answered = { ...card.intake, aiVia: 'reply', sent: { ...sent, at } } as HqIntake
    expect(hqPlusRouterToLine(answered, null)).toBe('Answered by «Ann retro» · 09:24 · working')
  })

  it('explains a limit refusal on the card', () => {
    const noChat = { pick: 'hq', project: null, why: 'x' } as const
    const refused = {
      ...card.intake,
      sent: undefined,
      noChat: { ...noChat, limit: { free: 6, min: 10 } }
    } as HqIntake
    expect(hqPlusRouterToLine(refused, null)).toBe('HQ chat not opened: 6% free < 10%')
    const unread = { ...refused, noChat: { ...noChat, limit: { free: null, min: 10 } } } as HqIntake
    expect(hqPlusRouterToLine(unread, null)).toBe('HQ chat not opened: Claude limit unreadable')
  })
})
