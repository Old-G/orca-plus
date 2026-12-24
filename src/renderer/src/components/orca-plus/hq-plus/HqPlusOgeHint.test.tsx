// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../../../shared/hq-plus-log'
import { hqPlusLook } from '../../../../../shared/hq-plus-kinds'
import {
  HQ_INTAKE_KIND,
  hqIntakeBellItem,
  readHqIntake,
  type HqIntake
} from '../../../../../shared/hq-slack-intake'
import {
  HQ_WAITING_REPLY_KIND,
  type HqWaitingReplyRef
} from '../../../../../shared/hq-waiting-reply-bell'
import { ogeHintKey, type OgeHint } from '../../../../../shared/oge-hint'
import type { PulseInboxItem } from '../../../../../shared/pulse-types'
import { useAppStore } from '@/store'
import { HqPlusCardView } from './HqPlusCard'
import { HqPlusOgeChats, HqPlusOgeHint } from './HqPlusOgeHint'
import { IncomingBrief, incomingBrief } from './IncomingBrief'
import { HqPlusRouterAnswerView } from './HqPlusRouterAnswer'
import { HqPlusRouterCardView } from './HqPlusRouterCard'

const AT = 1_800_000_000_000
const intake: HqIntake = {
  channel: 'D100',
  ts: '1800000000.000100',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'The label is on the list, can you check it?',
  links: [],
  files: [],
  permalink: null,
  at: AT,
  repoId: null,
  project: 'Store',
  summary: ''
}
const reply: HqWaitingReplyRef = {
  waitingId: 'w1',
  sessionId: null,
  worktreeId: null,
  project: null,
  question: 'Which phone hours?',
  askedAt: AT,
  author: 'Ann',
  replyTs: intake.ts,
  reply: 'Sunday to Thursday',
  link: null,
  byHand: true
}
const item = (kind: string, refId: string | null): PulseInboxItem => ({
  id: 'card-1',
  kind,
  title: 'Ann wrote',
  body: null,
  urgency: 'urgent',
  refKind: null,
  refId,
  actions: [],
  dedupeKey: null,
  createdAt: AT,
  readAt: null,
  doneAt: null,
  doneAction: null
})
const asked = item(HQ_INTAKE_KIND, hqIntakeBellItem(intake).refId ?? null)
const answered = item(HQ_WAITING_REPLY_KIND, JSON.stringify(reply))

const call = vi.fn<(request: { method: string }) => Promise<unknown>>()
const gives = (hints: Record<string, OgeHint>): void => {
  call.mockResolvedValue({ ok: true, result: { hints } })
}
const nextRead = (): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('api', undefined)
  Reflect.set(window, 'api', { runtime: { call }, pulseBell: {} })
  gives({})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window, 'api')
})

function feedCard(bare: boolean): React.JSX.Element {
  const card = {
    kind: 'card',
    id: 'inbox:card-1',
    type: 'bell',
    at: AT,
    open: true,
    title: 'Ann wrote',
    body: null,
    project: 'Store',
    sessionId: null,
    address: null,
    inbox: asked,
    entry: null,
    report: null,
    done: null
  } as unknown as HqPlusCard
  return (
    <HqPlusCardView
      bare={bare}
      card={card}
      look={hqPlusLook(card)}
      flash={false}
      hqPath={null}
      hqWorktreeId={null}
      when="09:00"
      threadLabel={null}
      onThread={null}
      chat={null}
      onOpenChat={null}
      onOpenLink={() => {}}
      onOpenReport={() => {}}
      onNotNow={null}
      onChanged={() => {}}
      expanded={false}
      onExpand={() => {}}
      onToWork={null}
    />
  )
}
const cards = {
  'a folded request': feedCard(false),
  'a part of a conversation': feedCard(true),
  'a Router card': (
    <HqPlusRouterCardView card={{ item: asked, intake }} now={AT} onTake={() => {}} />
  ),
  'a card of the manual mode': (
    <IncomingBrief
      brief={incomingBrief(asked, () => null, AT)}
      expanded={false}
      pending={false}
      onToggle={() => {}}
    />
  ),
  "a person's answer": (
    <HqPlusRouterAnswerView card={{ item: answered, reply }} now={AT} onTake={() => {}} />
  )
}

it.each(Object.entries(cards))(
  '%s gets one plain line, and without a hint stays as it was',
  async (_name, card) => {
    const { container } = render(
      <HqPlusOgeChats value={(id) => (id === 'c1' ? { item: null, name: 'Labels' } : null)}>
        {card}
      </HqPlusOgeChats>
    )
    const before = container.innerHTML
    const line = (): string | null | undefined => container.querySelector('.hqp-oge')?.textContent
    await nextRead()
    expect(container.innerHTML).toBe(before)

    gives({ 'card-1': { trust: 'exact', chat: 'c1', name: 'store/old-name' } })
    await nextRead()
    expect(line()).toBe('OGE would suggest: Labels')
    const shown = container.querySelector('.hqp-oge')!
    expect(shown.closest('button')).toBeNull()
    expect(shown.children).toHaveLength(0)

    gives({ 'card-1': { trust: 'hint', chat: 'c2', name: 'store/labels' } })
    await nextRead()
    expect(line()).toBe('OGE would suggest: store/labels, a guess')

    gives({ 'card-1': { trust: 'sort', chat: null, name: null } })
    await nextRead()
    expect(line()).toBe('OGE does not know, the choice is yours')

    gives({ 'card-1': { trust: 'exact', chat: 'c3', name: null } })
    await nextRead()
    expect(container.innerHTML).toBe(before)

    gives({ 'card-1': { trust: 'sort', chat: null, name: null } })
    await nextRead()
    call.mockRejectedValue(new Error('no such method'))
    await nextRead()
    expect(container.innerHTML).toBe(before)
  }
)

it('a done card and another kind ask for nothing', () => {
  expect(ogeHintKey(asked)).toBe('card-1')
  expect(ogeHintKey({ ...asked, doneAt: AT })).toBeNull()
  expect(ogeHintKey({ ...asked, kind: 'hq-remind' })).toBeNull()
  expect(ogeHintKey(null)).toBeNull()
})

const routed = (route: boolean): string | null =>
  hqIntakeBellItem({
    ...intake,
    ...(route
      ? {
          route: {
            target: 'c-old',
            targetTitle: 'Old address',
            repoId: null,
            project: null,
            level: 'worker',
            how: 'model',
            why: 'the old router',
            auto: false,
            alternatives: [],
            confidence: 0.9,
            model: null
          }
        }
      : {})
  }).refId ?? null
const drawn = (
  trust: OgeHint['trust'] | null,
  over: { chat?: string; route?: boolean } = {}
): PulseInboxItem => ({
  ...asked,
  refId: routed(over.route ?? true),
  engine: {
    kind: 'oge',
    members: [
      { id: 'card-1', refId: null },
      { id: 'card-2', refId: null }
    ],
    chat: over.chat ?? null,
    trust,
    needs: 'unsure'
  }
})
async function lineOf(shown: PulseInboxItem): Promise<string | null | undefined> {
  const { container } = render(
    <HqPlusOgeChats value={(id) => (id === 'c1' ? { item: null, name: 'Labels' } : null)}>
      <HqPlusOgeHint item={shown} />
    </HqPlusOgeChats>
  )
  await nextRead()
  const line = container.querySelector('.hqp-oge')?.textContent
  cleanup()
  return line
}

it('a card OGE has not answered says so', async () => {
  expect(await lineOf(drawn(null))).toBe('OGE has not answered yet')
  // Not in OGE's list (pasted text, a mail, a person's answer), or the old router draws it.
  expect(await lineOf(asked)).toBeUndefined()
  expect(await lineOf(answered)).toBeUndefined()
  // The answer came for another line of the folded card.
  expect(await lineOf(drawn('exact', { chat: 'c1' }))).toBe('OGE would suggest: Labels')
})

it('a card OGE cannot place keeps the old address and says so', async () => {
  gives({ 'card-1': { trust: 'sort', chat: null, name: null } })
  const card = drawn('sort')
  expect(await lineOf(card)).toBe('OGE does not know, the address is the old router’s')
  render(
    <HqPlusRouterCardView
      card={{ item: card, intake: readHqIntake(card.refId)! }}
      now={AT}
      onTake={() => {}}
    />
  )
  expect(document.body.textContent).toContain('Old address')
  cleanup()
  expect(await lineOf(drawn('sort', { route: false }))).toBe(
    'OGE does not know, the choice is yours'
  )
  // Its first line is unknown to OGE, the address came with the second.
  expect(await lineOf(drawn('exact', { chat: 'c1' }))).toBe('OGE would suggest: Labels')
})

const closedWork = (over: Partial<HqIntake>, route: boolean): PulseInboxItem => {
  const card = drawn('exact', { chat: 'c1', route })
  const said = { ...readHqIntake(card.refId)!, ...over }
  return {
    ...card,
    refId: hqIntakeBellItem(said).refId ?? null,
    engine: { ...card.engine!, work: 'Label printing', closed: true }
  }
}
const showCard = (card: PulseInboxItem): string[] => {
  render(
    <HqPlusRouterCardView
      card={{ item: card, intake: readHqIntake(card.refId)! }}
      now={AT}
      onTake={() => {}}
    />
  )
  return screen.getAllByRole('button').map((button) => button.textContent ?? '')
}

it('a card whose chat closed names its work and offers a new chat', async () => {
  const inStore = { repoId: 'r1', project: 'Store' }
  const cases = [
    [inStore, false, ['New chat in Store', 'HQ dispatcher', 'Pick a chat']],
    [{}, false, ['HQ dispatcher', 'Pick a chat']],
    [inStore, true, ['Send', 'New chat in Store', 'Other chat…']],
    [{}, true, ['Send', 'HQ dispatcher', 'Other chat…']]
  ] as const
  for (const [over, route, buttons] of cases) {
    const card = closedWork(over, route)
    expect(await lineOf(card)).toBe('Work «Label printing», its chat is closed')
    expect(showCard(card).slice(0, buttons.length)).toEqual(buttons)
    cleanup()
  }
  // The chat is closed and OGE knows no work: said so, nothing more is offered.
  const { work: _work, ...engine } = closedWork(inStore, true).engine!
  const unknown = { ...closedWork(inStore, true), engine }
  expect(await lineOf(unknown)).toBe('OGE names Labels, but that chat is closed')
  // The old view: OGE's file names the work, the card is not drawn by it.
  gives({ 'card-1': { trust: 'exact', chat: 'c1', name: null, work: 'Label printing' } })
  expect(await lineOf(asked)).toBe('OGE would suggest: Labels')
})

it('nothing starts until the owner presses', async () => {
  const start = vi.fn(async () => ({ sessionId: 'new-1' }))
  const close = vi.fn(async () => undefined)
  Reflect.set(window, 'api', {
    runtime: { call },
    pulseBell: { prepareIntakeStart: start, closeIntake: close }
  })
  const before = useAppStore.getState().worktreesByRepo
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the button reads only these fields.
  const store = [{ id: 'w1', isMainWorktree: true }] as unknown as (typeof before)[string]
  useAppStore.setState({ worktreesByRepo: { r1: store } })
  try {
    showCard(closedWork({ repoId: 'r1', project: 'Store' }, false))
    await nextRead()
    await nextRead()
    expect(start).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: 'New chat in Store' })
    await act(async () => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith('w1', expect.any(String), expect.any(Object))
    expect(close).toHaveBeenCalledTimes(1)
  } finally {
    useAppStore.setState({ worktreesByRepo: before })
  }
})
