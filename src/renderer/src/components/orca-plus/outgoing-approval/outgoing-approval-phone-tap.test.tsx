// @vitest-environment happy-dom
// One tap on the phone sends a message to people: it must be a tap on a button that stood still under the finger.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mobileApproveWords } from '../../../../../../mobile/src/hq-plus/mobile-approve-copy'
import {
  MobileApproveDecision,
  type HqpApproveReply
} from '../../../../../../mobile/src/hq-plus/MobileApproveDecision'

const onSend = vi.fn((_reply: HqpApproveReply) => {})
const tops = new Map<string, number>()
let shift = 0

const card = (busy = false) => (
  <MobileApproveDecision
    preview={{
      draftId: 'd1',
      room: null,
      title: 'Slack · send message → #acme-hub',
      body: 'Hello Ann',
      target: '#acme-hub',
      thread: null,
      editable: true,
      expires: 1,
      token: '1'.repeat(64),
      work: null,
      place: null,
      source: null,
      move: { to: 'clickup', task: { id: 'TASK-1', name: 'Returns', url: null } },
      threads: [],
      workOptions: null,
      always: { targetName: 'Ann' }
    }}
    held={{ place: null, title: '', head: '', text: '', unread: true, at: null, canEdit: true }}
    hold={{ draft: () => ({}), keep: () => {} }}
    spaces={[]}
    words={mobileApproveWords((_key, fallback) => fallback, 'en')}
    dark
    box={null}
    busy={busy}
    error={null}
    hint={null}
    press="one"
    onSend={onSend}
    onOpenChat={null}
    onOpenLink={() => {}}
  />
)

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  shift = 0
  tops.clear()
  tops.set('Approve', 300)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = (tops.get(this.textContent ?? '') ?? 360) + shift
    return new DOMRect(0, top, 80, 44)
  })
})
afterEach(() => {
  cleanup()
  onSend.mockClear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const approve = () => screen.getByRole('button', { name: 'Approve' })
const down = () => fireEvent.pointerDown(approve(), { pointerType: 'touch' })
const lift = () => fireEvent.click(approve(), { detail: 1 })
const tap = () => {
  down()
  wait(80)
  lift()
}

it('a tap on a button that stood still sends once, however often it is tapped', () => {
  render(card())
  wait(1000)
  tap()
  wait(100)
  tap()
  expect(onSend.mock.calls).toEqual([[{ action: 'approve' }]])
})

it('a button that came under the finger just before it landed sends nothing', () => {
  render(card())
  wait(5000)
  shift = 60
  wait(250)
  tap()
  expect(onSend).not.toHaveBeenCalled()
  expect(screen.getByRole('status').textContent).toContain('nothing was sent')
  wait(1000)
  tap()
  expect(onSend).toHaveBeenCalledTimes(1)
})

it('a button that moved between two looks, or while the finger was down, sends nothing', () => {
  render(card())
  wait(5000)
  shift = 60
  tap()
  expect(onSend).not.toHaveBeenCalled()
  wait(5000)
  down()
  shift = 0
  lift()
  expect(onSend).not.toHaveBeenCalled()
})

it('a card that has just come up, or could not be pressed a moment ago, takes no tap', () => {
  const { rerender } = render(card())
  tap()
  expect(onSend).not.toHaveBeenCalled()
  rerender(card(true))
  wait(5000)
  rerender(card())
  tap()
  expect(onSend).not.toHaveBeenCalled()
})

it("the owner's own scroll does not count as a move; one he did not make does", () => {
  render(card())
  wait(5000)
  const scroll = (by: number) => {
    shift -= by
    document.documentElement.scrollTop += by
    fireEvent.scroll(document.documentElement)
  }
  fireEvent(document, new Event('touchmove'))
  for (let step = 0; step < 20; step++) {
    wait(50)
    scroll(10)
  }
  wait(200)
  tap()
  expect(onSend).toHaveBeenCalledTimes(1)
  wait(5000)
  scroll(60)
  wait(200)
  tap()
  expect(onSend).toHaveBeenCalledTimes(1)
})

it('a tap on the words of a checkbox ticks it', () => {
  render(card())
  wait(1000)
  const box = screen.getByRole('checkbox')
  fireEvent.pointerDown(screen.getByText(/Approve sends the next ones/), { pointerType: 'touch' })
  fireEvent.click(box, { detail: 1 })
  expect(box.getAttribute('aria-checked')).toBe('true')
})
