// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatContextUsageSummary } from '../../../../../shared/native-chat/native-chat-context-usage-summary'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values?.[name] ?? '')
}))

const USAGE: NativeChatContextUsageSummary = {
  usedTokens: 42_000,
  windowTokens: 200_000,
  percentage: 21,
  estimated: false,
  rows: [
    { name: 'Messages', tokens: 30_000, percentage: 15 },
    { name: 'System tools', tokens: 12_000, percentage: 6 }
  ]
}

let container: HTMLDivElement
let root: Root
let composer: HTMLTextAreaElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  composer = document.createElement('textarea')
  document.body.appendChild(composer)
  composer.focus()
  root = createRoot(container)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function renderRing(usage = USAGE): Promise<HTMLButtonElement> {
  const { NativeChatContextUsageRing } = await import('./NativeChatContextUsageRing')
  await act(async () => root.render(<NativeChatContextUsageRing usage={usage} />))
  const trigger = document.querySelector<HTMLButtonElement>(
    'button[data-native-chat-context-usage]'
  )
  if (!trigger) {
    throw new Error('Missing context usage ring')
  }
  return trigger
}

function card(): HTMLElement | null {
  return document.querySelector('[data-slot="popover-content"]')
}

async function dispatch(target: EventTarget, event: Event): Promise<void> {
  await act(async () => target.dispatchEvent(event))
}

async function advance(ms: number): Promise<void> {
  await act(async () => vi.advanceTimersByTime(ms))
}

// Radix restores focus a task after the card unmounts.

async function pressEscape(): Promise<void> {
  await dispatch(
    document,
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

/** Returns the mousedown so a test can check the browser was told not to move focus. */
async function click(trigger: HTMLElement): Promise<MouseEvent> {
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  await dispatch(trigger, press)
  await dispatch(trigger, new MouseEvent('click', { bubbles: true, cancelable: true }))
  return press
}

function pointer(type: 'pointerover' | 'pointerout', pointerType: string): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    pointerType,
    relatedTarget: type === 'pointerout' ? document.body : null
  })
}

describe('NativeChatContextUsageRing', () => {
  it('stays open while the pointer crosses the gap from the ring into the card', async () => {
    const trigger = await renderRing()
    const hoverTarget = trigger.parentElement!
    await dispatch(hoverTarget, pointer('pointerover', 'mouse'))
    await advance(150)

    await dispatch(hoverTarget, pointer('pointerout', 'mouse'))
    await advance(50)
    await dispatch(card()!, pointer('pointerover', 'mouse'))
    await advance(500)

    expect(card()?.textContent).toContain('Messages')
  })

  it('never opens for a pointer that crosses the ring faster than the hover delay', async () => {
    const trigger = await renderRing()
    const hoverTarget = trigger.parentElement!

    await dispatch(hoverTarget, pointer('pointerover', 'mouse'))
    expect(card()).toBeNull()
    await advance(100)
    await dispatch(hoverTarget, pointer('pointerout', 'mouse'))
    await advance(500)

    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(card()).toBeNull()
  })

  it('dismisses the hover card and cancels pending hover when a context menu opens', async () => {
    const trigger = await renderRing()
    const contextMenu = () =>
      dispatch(trigger, new MouseEvent('contextmenu', { bubbles: true, button: 2 }))

    await dispatch(trigger.parentElement!, pointer('pointerover', 'mouse'))
    await contextMenu()
    await advance(500)
    expect(card()).toBeNull()

    await dispatch(trigger.parentElement!, pointer('pointerout', 'mouse'))
    await dispatch(trigger.parentElement!, pointer('pointerover', 'mouse'))
    await advance(150)
    expect(card()).not.toBeNull()
    await contextMenu()
    expect(card()).toBeNull()
  })
  it('does not reopen a card dismissed with Escape once a stale hover would have fired', async () => {
    const trigger = await renderRing()

    await dispatch(trigger.parentElement!, pointer('pointerover', 'mouse'))
    await click(trigger)
    await pressEscape()
    await advance(500)

    expect(card()).toBeNull()
  })

  it('drops a pending hover when the ring unmounts', async () => {
    const removeListener = vi.spyOn(document, 'removeEventListener')
    const trigger = await renderRing()

    await dispatch(trigger.parentElement!, pointer('pointerover', 'mouse'))
    expect(vi.getTimerCount()).toBe(1)
    await act(async () => root.render(null))

    expect(vi.getTimerCount()).toBe(0)
    expect(removeListener).toHaveBeenCalledWith('keydown', expect.any(Function), true)
  })

  it('spends an Escape typed in the composer on closing the card, not on stopping the agent', async () => {
    const { NativeChatContextUsageRing } = await import('./NativeChatContextUsageRing')
    const { useNativeChatComposerKeyDown } =
      await import('@/components/native-chat/composer/editor/use-native-chat-composer-keydown')
    const interrupt = vi.fn()
    function ComposerWithRing(): React.JSX.Element {
      const onKeyDown = useNativeChatComposerKeyDown({
        autocomplete: { mode: 'none' },
        mentionFiles: { files: [], loading: false, failed: false },
        completeMention: vi.fn(),
        activeSuggestion: 0,
        draft: '',
        isComposing: () => false,
        completePickerItem: vi.fn(),
        dispatchPickerCommand: vi.fn(),
        dismissPicker: vi.fn(),
        interrupt,
        send: vi.fn(),
        setActiveSuggestion: vi.fn(),
        setDraft: vi.fn(),
        setCaret: vi.fn()
      })
      return (
        <>
          <textarea data-testid="composer" onKeyDown={onKeyDown} />
          <NativeChatContextUsageRing usage={USAGE} />
        </>
      )
    }
    await act(async () => root.render(<ComposerWithRing />))
    const field = document.querySelector<HTMLTextAreaElement>('[data-testid="composer"]')!
    field.focus()
    await click(
      document.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')!
    )
    const escape = () =>
      dispatch(
        field,
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )

    await escape()
    expect(card()).toBeNull()
    expect(interrupt).not.toHaveBeenCalled()

    await escape()
    expect(interrupt).toHaveBeenCalledOnce()
  })
})

// Custom build (chat-continue-new, T6): a big idle chat tints the ring and offers a fresh chat.
const START = vi.fn(async () => true)
const OFFER = { usedTokens: 420_000, idleMs: 3 * 60 * 60_000, starting: false, start: START }

describe('NativeChatContextUsageRing continue in new chat', () => {
  const BIG: NativeChatContextUsageSummary = {
    usedTokens: 420_000,
    windowTokens: 1_000_000,
    percentage: 42,
    estimated: false,
    rows: []
  }

  async function renderWithOffer(): Promise<HTMLButtonElement> {
    const { NativeChatContextUsageRing } = await import('./NativeChatContextUsageRing')
    const { NativeChatContinueNewContext } = await import('./native-chat-continue-new-context')
    await act(async () =>
      root.render(
        <NativeChatContinueNewContext.Provider value={OFFER}>
          <NativeChatContextUsageRing usage={BIG} />
        </NativeChatContinueNewContext.Provider>
      )
    )
    return document.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')!
  }

  it('shows nothing extra without an offer', async () => {
    const trigger = await renderRing(BIG)
    expect(trigger.dataset.nativeChatContinueNew).toBeUndefined()
    await click(trigger)
    expect(card()?.querySelector('[data-native-chat-continue-new]')).toBeNull()
  })

  it('tints the ring and starts the new chat from the card', async () => {
    START.mockClear()
    const trigger = await renderWithOffer()
    expect(trigger.dataset.nativeChatContinueNew).toBe('true')
    // On the svg: HQ+ styles `button { color: inherit }`, which would beat a class on the button.
    expect(trigger.querySelector('svg')?.classList.contains('text-amber-500')).toBe(true)
    await click(trigger)
    const offer = card()?.querySelector('[data-native-chat-continue-new]')
    expect(offer?.textContent).toContain('Idle 3 h')
    expect(offer?.textContent).toContain('420k')
    const button = offer?.querySelector('button')
    expect(button?.textContent).toContain('Continue in new chat')
    await dispatch(button!, new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(START).toHaveBeenCalledOnce()
  })
})
