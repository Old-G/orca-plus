// Custom build (hq-send-to-project): «→ project» on the phone; only the Mac is a stub.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import en from '../i18n/locales/en.json'
import ru from '../i18n/locales/ru.json'
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))

import { HqpCardSettling } from './hqp-card-settling'
import {
  button,
  cardOf,
  labels,
  NOW,
  out,
  project,
  PROJECTS,
  words
} from './hqp-project-card-test-kit'
import { MobileHqPlusCard } from './MobileHqPlusCard'

const SEND = 'hq.sendCardToProject'
const STATES = 'hq.projectLeadStates'
const PARTS = 'hq.cardParts'
const AGAIN = 'hq.sendCardToProjects'
const LEAVE = 'hq.leaveCardPart'
const CARD = cardOf()

type Call = { method: string; params: Record<string, unknown>; options?: SendRequestOptions }
let link: 'connected' | 'reconnecting'
let calls: Call[]
let send: (params: Record<string, unknown>) => unknown
let states: () => unknown
let parts: () => unknown
let again: (params: Record<string, unknown>) => unknown
let settling: HqpCardSettling
let trees: ReactTestRenderer[]
const onChanged = vi.fn()
const openChat = vi.fn()

const refusal = (code: string, message: string) => ({ refused: { code, message } })
const client = {
  getState: () => link,
  onStateChange: () => () => {},
  sendRequest: async (
    method: string,
    params: Record<string, unknown>,
    options?: SendRequestOptions
  ) => {
    if (link !== 'connected' && options?.failWhenDisconnected) {
      throw new Error(`Not connected: ${method}`)
    }
    calls.push({ method, params, options })
    const said =
      method === SEND
        ? await send(params)
        : method === STATES
          ? await states()
          : method === PARTS
            ? await parts()
            : method === AGAIN || method === LEAVE
              ? await again(params)
              : method === 'hqProjects.list'
                ? { ok: true, pages: ['wiki', 'docs', 'acme-store'].map((slug) => ({ slug })) }
                : { ok: true }
    return said && typeof said === 'object' && 'refused' in said
      ? { id: '1', ok: false, error: said.refused }
      : { id: '1', ok: true, result: said }
  }
} as unknown as RpcClient

const elementOf = (card: HqPlusCard) =>
  createElement(MobileHqPlusCard, {
    key: card.id,
    card,
    flash: false,
    bare: true,
    ctx: {
      client,
      hqPath: null,
      chatOf: (id: string | null) => (id === 's1' ? { title: 'Store lead' } : null) as never,
      colorOf: () => null,
      openChat,
      openLink: () => {},
      openReport: () => {},
      onChanged,
      settling
    }
  })
const draw = async (card = CARD): Promise<ReactTestRenderer> => {
  let tree!: ReactTestRenderer
  await act(async () => {
    tree = create(elementOf(card))
  })
  trees.push(tree)
  return tree
}
const redraw = (tree: ReactTestRenderer, card: HqPlusCard) =>
  act(async () => tree.update(elementOf(card)))
const press = (tree: ReactTestRenderer, label: string, times = 1) =>
  act(async () => {
    const { disabled, onClick } = button(tree, label).props
    expect(disabled, label).not.toBe(true)
    for (let n = 0; n < times; n++) {
      onClick({ detail: 1 })
    }
  })
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const sent = () => calls.filter(({ method }) => method === SEND)
const said = (tree: ReactTestRenderer) => words(tree.root)

const TAKEN = { project: 'acme-store', sessionId: 's1', started: false }
const WAITING = { state: 'waiting', project: 'acme-store', note: 'It is on its way.' }

const SPLIT = cardOf({ deliveryPending: true })
const asked = (method: string) => calls.filter((call) => call.method === method)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  settling = new HqpCardSettling()
  link = 'connected'
  calls = []
  trees = []
  send = () => ({ state: 'sent', ...TAKEN })
  states = () => [
    { slug: 'acme-store', state: 'open', sessionId: 's1' },
    { slug: 'docs', state: 'new' }
  ]
  parts = () => refusal('forbidden', 'Not available to mobile')
  again = () => out('sent', 'waiting')
  onChanged.mockReset()
  openChat.mockReset()
})
afterEach(() => {
  act(() => trees.forEach((tree) => tree.unmount()))
  vi.useRealTimers()
})

it('offers the projects first, and says what the first would do', async () => {
  const tree = await draw()
  expect(labels(tree)).toEqual(['→ Acme store', '→ Docs', 'other…', 'To work', 'Done', 'To chat'])
  const main = buttons(tree).filter((node) => node.props['data-main'] === 'true')
  expect(main.map(words)).toEqual(['→ Acme store'])
  expect(said(tree)).toContain('Its lead is open: Store lead')
  expect(calls.filter(({ method }) => method !== PARTS)).toEqual([
    {
      method: STATES,
      params: { slugs: ['acme-store', 'docs'], id: 'b1', refId: CARD.inbox!.refId },
      options: undefined
    }
  ])
})

it('«other…» lists the other projects of HQ and sends to the picked one', async () => {
  const tree = await draw()
  await press(tree, 'other…')
  expect(labels(tree)).toContain('→ wiki')
  expect(labels(tree).filter((label) => label.startsWith('→'))).toHaveLength(3)
  await press(tree, '→ wiki')
  expect(sent().map(({ params }) => params.slug)).toEqual(['wiki'])
})

it('sends once for two taps and for two copies of the card, and the card leaves', async () => {
  let answer = (_reply: unknown): void => {}
  send = () => new Promise((resolve) => (answer = resolve))
  const [feed, board] = [await draw(), await draw()]
  await press(feed, '→ Acme store', 2)
  expect(labels(board)).not.toContain('→ Acme store')
  expect(button(board, 'To work').props.disabled).toBe(true)
  expect(said(board)).toContain('Sending to Acme store…')
  expect(sent()).toEqual([
    {
      method: SEND,
      params: { slug: 'acme-store', id: 'b1', refId: CARD.inbox!.refId },
      options: { failWhenDisconnected: true }
    }
  ])
  expect(settling.hidden(CARD)).toBe(false)
  await act(async () => answer({ state: 'sent', ...TAKEN }))
  expect(settling.hidden(CARD)).toBe(true)
  expect(onChanged).toHaveBeenCalled()
  // A newer message opens the card again under the same id.
  expect(settling.hidden(cardOf({ text: 'And the title too' }, { createdAt: NOW + 1 }))).toBe(false)
})

it('a project and another button tapped in one frame are one decision', async () => {
  const tree = await draw()
  const [project, done] = ['→ Acme store', 'Done'].map((label) => button(tree, label).props.onClick)
  await act(async () => {
    project({ detail: 1 })
    done({ detail: 1 })
  })
  expect(sent()).toHaveLength(1)
  expect(calls.map(({ method }) => method)).not.toContain('pulse.markInboxDone')

  settling = new HqpCardSettling()
  calls = []
  const other = await draw()
  const [again, first] = ['→ Acme store', 'Done'].map((l) => button(other, l).props.onClick)
  await act(async () => {
    first({ detail: 1 })
    again({ detail: 1 })
  })
  expect(sent()).toEqual([])
})

it('without a link sends nothing, then or later', async () => {
  const tree = await draw()
  link = 'reconnecting'
  await press(tree, '→ Acme store')
  link = 'connected'
  await wait(60_000)
  expect(sent()).toEqual([])
  expect(said(tree)).toContain('Not sent: no connection to your Mac.')
  expect(labels(tree)).toContain('→ Acme store')
})

it.each([
  [
    'a lost answer',
    () => {
      throw markRpcDeliveryUnknown(new Error('Request timed out'))
    }
  ],
  ['an unreadable answer', () => ({ state: 'later' })],
  ['«waiting»', () => WAITING]
])('%s is only checked, never sent again', async (_, first) => {
  const answers = [first, () => WAITING, () => WAITING, () => ({ state: 'sent', ...TAKEN })]
  send = () => answers.shift()!()
  const tree = await draw()
  await press(tree, '→ Acme store')
  expect(said(tree)).toContain('Checking whether Acme store got the message…')
  expect(labels(tree).filter((label) => label.startsWith('→'))).toEqual([])
  expect(button(tree, 'Done').props.disabled).toBe(true)
  await wait(4_000)
  // The card gets a new message meanwhile: the check still asks about the one he sent.
  await redraw(tree, cardOf({ text: 'And the title too' }))
  await wait(4_000)
  await wait(4_000)
  expect(sent().map(({ params }) => params.check)).toEqual([undefined, true, true, true])
  expect(new Set(sent().map(({ params }) => params.refId))).toEqual(new Set([CARD.inbox!.refId]))
  expect(settling.hidden(CARD)).toBe(true)
})

it('a card left during a check goes on with it when it is opened again', async () => {
  send = () => WAITING
  const tree = await draw()
  await press(tree, '→ Acme store')
  act(() => tree.unmount())
  trees = []
  const again = await draw()
  expect(said(again)).toContain('Checking whether Acme store got the message…')
  await wait(4_000)
  expect(sent().map(({ params }) => params.check)).toEqual([undefined, true])
})

it('checks end: the card is let go, and only «Check again» asks', async () => {
  send = () => WAITING
  const tree = await draw()
  await press(tree, '→ Acme store')
  for (let n = 0; n < 60; n++) {
    await wait(4_000)
  }
  expect(sent()).toHaveLength(46)
  expect(button(tree, 'Done').props.disabled).toBe(false)
  expect(labels(tree).filter((label) => label.startsWith('→'))).toEqual([])
  await press(tree, 'Check again')
  expect(sent().at(-1)!.params.check).toBe(true)
})

it('checks end by time, however slow each answer is', async () => {
  send = () => new Promise((resolve) => setTimeout(() => resolve(WAITING), 12_000))
  const tree = await draw()
  await press(tree, '→ Acme store')
  await wait(12_000)
  for (let n = 0; n < 50; n++) {
    await wait(4_000)
  }
  expect(button(tree, 'Done').props.disabled).toBe(false)
  const asked = sent().length
  for (let n = 0; n < 10; n++) {
    await wait(4_000)
  }
  expect(sent()).toHaveLength(asked)
})

it('a failed check leaves the message where it was', async () => {
  const answers: unknown[] = [WAITING, refusal('runtime_error', 'HQ+ is still starting')]
  send = () => answers.shift() ?? WAITING
  const tree = await draw()
  await press(tree, '→ Acme store')
  await wait(4_000)
  expect(labels(tree).filter((label) => label.startsWith('→'))).toEqual([])
  expect(said(tree)).toContain('Checking whether')
})

it('sent in part keeps the card and says what did not go', async () => {
  send = () => ({
    state: 'partial',
    ...TAKEN,
    note: 'A part of it did not go.',
    notice: 'Your note stayed.'
  })
  const tree = await draw()
  await press(tree, '→ Acme store')
  expect(settling.hidden(CARD)).toBe(false)
  await wait(60_000)
  expect(said(tree)).toContain('Sent to Acme store in part')
  expect(said(tree)).toContain('A part of it did not go.')
  expect(said(tree)).toContain('Your note stayed.')
  expect(labels(tree)).not.toContain('→ Acme store')
  await press(tree, 'Open «Store lead»')
  expect(openChat).toHaveBeenCalledOnce()
  await redraw(tree, cardOf({ text: 'What is left' }))
  expect(labels(tree)).toContain('→ Acme store')
  expect(sent()).toHaveLength(1)
})

it.each([
  ['sent', { state: 'sent', ...TAKEN }],
  ['waiting', WAITING]
])('a notice on «%s» is shown', async (_, reply) => {
  send = () => ({ ...reply, notice: 'Your note did not go.' })
  const tree = await draw()
  await press(tree, '→ Acme store')
  expect(settling.hidden(CARD)).toBe(false)
  expect(said(tree)).toContain('Your note did not go.')
})

it('a refusal says why and leaves every way open', async () => {
  send = () => ({ state: 'refused', reason: 'other-room', error: 'It belongs to another room.' })
  const tree = await draw()
  await press(tree, '→ Acme store')
  expect(said(tree)).toContain('It belongs to another room.')
  expect(labels(tree)).toEqual(['→ Acme store', '→ Docs', 'other…', 'To work', 'Done', 'To chat'])
  expect(button(tree, 'To work').props.disabled).toBe(false)
})

it.each([
  ['a refusal', { state: 'refused', reason: 'gone', error: 'It has changed.' }, 'It has changed.'],
  ['a partial', { state: 'partial', ...TAKEN, note: 'A part did not go.' }, 'A part did not go.']
])('%s is told over a line that joined meanwhile, until the card closes', async (_, reply, why) => {
  send = () => reply
  const tree = await draw()
  await press(tree, '→ Acme store')
  const joined = cardOf({ text: 'And the title too' }, { createdAt: NOW + 1 })
  await redraw(tree, joined)
  expect(said(tree)).toContain(why)
  expect(labels(tree)).toContain('→ Acme store')
  await redraw(tree, { ...joined, open: false })
  await redraw(tree, cardOf({ text: 'New words' }, { createdAt: NOW + 2 }))
  expect(said(tree)).not.toContain(why)
})

it('an old answer is not told on a card opened anew', async () => {
  send = () => ({ state: 'refused', reason: 'gone', error: 'It has changed.' })
  await press(await draw(), '→ Acme store')
  await wait(3_600_000)
  const anew = cardOf({ text: 'New words' }, { createdAt: NOW + 3_600_000 })
  expect(said(await draw(anew))).not.toContain('It has changed.')
})

it('what went in part is not asked about again while the card still says it is on its way', async () => {
  send = () => ({ state: 'partial', ...TAKEN, note: 'A part did not go.' })
  const tree = await draw()
  await press(tree, '→ Acme store')
  await redraw(tree, cardOf({ deliveryPending: true }))
  expect(said(tree)).toContain('A part did not go.')
  expect(labels(tree)).not.toContain('Check again')
  expect(labels(tree).filter((label) => label.startsWith('→'))).toEqual([])
})

it('a talk back with a new message may be pressed though its part was just decided', () => {
  const talk = (at: number) =>
    ({
      ...CARD,
      id: 'conversation:1',
      type: 'conversation',
      at,
      conversation: { parts: [CARD, cardOf({}, { id: 'b2' })] }
    }) as unknown as HqPlusCard
  const hold = settling.of(talk(NOW), client)
  expect(hold.begin()).toBe(true)
  expect(settling.begun(talk(NOW))).toBe(true)
  // The same message on its own card is the same decision.
  expect(settling.begun(CARD)).toBe(true)
  hold.end(null)
  expect(settling.begun(talk(NOW + 1))).toBe(false)

  settling = new HqpCardSettling()
  settling.of(CARD, client).begin()
  expect(settling.begun(talk(NOW))).toBe(true)
})

it('after a refusal here, a send made on the Mac can still be asked about', async () => {
  send = () => ({ state: 'refused', reason: 'unverified', error: 'Not now.' })
  const tree = await draw()
  await press(tree, '→ Docs')
  await redraw(tree, cardOf({ text: 'And the title too', deliveryPending: true }))
  expect(labels(tree)).not.toContain('→ Docs')
  send = () => ({ state: 'waiting', project: 'acme-store', note: 'It is on its way.' })
  await press(tree, 'Check again')
  expect(sent().map(({ params }) => params.check)).toEqual([undefined, true])
  // Nobody has named the project yet.
  expect(said(tree)).toContain('already on its way to a chat')
  expect(said(tree)).not.toContain('Checking whether')
})

const LEADS = [
  { sessionId: 's1', name: 'store/lead' },
  { sessionId: 's2', name: 'store/lead-2' }
]
it('several leads are named, before the press and after, and «To work» opens the card on the Mac', async () => {
  const blocked = { reason: 'several-leads', error: 'Several open leads.', leads: LEADS }
  states = () => [{ slug: 'acme-store', state: 'blocked', ...blocked }]
  expect(said(await draw())).toContain('Open leads: store/lead, store/lead-2.')
  states = () => [{ slug: 'acme-store', state: 'new' }]
  const tree = await draw()
  expect(said(tree)).not.toContain('Open leads')
  send = () => ({ state: 'refused', ...blocked })
  await press(tree, '→ Docs')
  expect(said(tree)).toContain('Several open leads.')
  expect(said(tree)).toContain('Open leads: store/lead, store/lead-2.')
  await press(tree, 'To work')
  expect(calls.at(-1)).toMatchObject({
    method: 'hqProjects.runBellActionOnDesktop',
    params: { itemId: 'b1', actionId: 'intake-open' }
  })
})

it('leads found by a press on another project are named as its own', async () => {
  const tree = await draw()
  send = () => ({
    state: 'refused',
    reason: 'several-leads',
    error: 'Several open leads.',
    project: 'acme-store',
    leads: LEADS
  })
  await press(tree, '→ Docs')
  expect(said(tree)).toContain('Open leads of Acme store: store/lead, store/lead-2.')
})

const PLAIN = ['To work', 'Done', 'To chat']
it.each(['method_not_found', 'forbidden'])(
  'an old Mac (%s) keeps the card as it was',
  async (code) => {
    let answer = (_reply: unknown): void => {}
    states = () => new Promise((resolve) => (answer = resolve))
    const tree = await draw()
    expect(labels(tree)).toEqual(PLAIN)
    await act(async () => answer(refusal(code, 'Unknown method')))
    expect(labels(tree)).toEqual(PLAIN)
  }
)

it('a hint that could not be read does not take the projects away', async () => {
  states = () => refusal('runtime_error', 'HQ+ is still starting')
  expect(labels(await draw())).toContain('→ Acme store')
})

it.each([
  ['GitLab', cardOf({ channel: 'gitlab' })],
  ['mail', cardOf({ channel: 'gmail' })],
  ['pasted text', cardOf({ channel: 'text' })],
  ['Manual', cardOf({}, { actions: [{ id: 'hq-incoming-review', label: 'Review on Mac' }] })],
  ['sent', cardOf({ sent: { chat: 's1', title: 'Store lead', at: NOW } })],
  ['taken', cardOf({ taken: { chat: 's1', title: 'Store lead', at: NOW, report: null } })],
  ['no project', cardOf({ route: null })],
  ['closed', { ...CARD, open: false }]
])('%s has no project buttons and asks the Mac nothing', async (_, card) => {
  const tree = await draw(card)
  expect(labels(tree).filter((label) => /^→|other…/.test(label))).toEqual([])
  expect(calls).toEqual([])
})

it('a ClickUp card has them', async () => {
  expect(labels(await draw(cardOf({ channel: 'clickup' })))).toContain('→ Acme store')
})

it('a card already on its way can only be checked', async () => {
  const tree = await draw(cardOf({ deliveryPending: true }))
  expect(labels(tree).filter((label) => label.startsWith('→'))).toEqual([])
  await press(tree, 'Check again')
  expect(sent().map(({ params }) => params.check)).toEqual([true])
})

it('a card the Mac sent to several projects says who has it and sends again only to the one without', async () => {
  parts = () => out('sent', 'stopped')
  const tree = await draw(SPLIT)
  expect(said(tree)).toContain('Acme store: sent')
  expect(said(tree)).toContain('Docs: not sent. Its lead gave it back.')
  expect(said(tree)).not.toContain('already on its way')
  expect(labels(tree)).toEqual(['Send again', 'Leave out', 'To work', 'Done', 'To chat'])
  await press(tree, 'Send again', 2)
  expect(asked(AGAIN).map(({ params }) => params)).toEqual([
    { slugs: ['docs'], id: 'b1', refId: SPLIT.inbox!.refId }
  ])
  expect(asked(AGAIN)[0].options).toMatchObject({ failWhenDisconnected: true })
  expect(sent()).toEqual([])
})

it('«Leave out» names the project, and the card leaves once the rest have it', async () => {
  parts = () => out('sent', 'stopped')
  again = () => ({ state: 'sent', names: ['Acme store'] })
  const tree = await draw(SPLIT)
  await press(tree, 'Leave out')
  expect(asked(LEAVE).map(({ params }) => params.slug)).toEqual(['docs'])
  expect(settling.hidden(SPLIT)).toBe(true)
  expect(onChanged).toHaveBeenCalled()
})

it('several leads of a project are picked from here', async () => {
  parts = () =>
    out('sent', 'stopped', {
      leads: [
        { sessionId: 's1', name: 'docs/lead' },
        { sessionId: 's2', name: 'docs/lead-2' }
      ]
    })
  const tree = await draw(SPLIT)
  expect(labels(tree)).not.toContain('Send again')
  await press(tree, '→ docs/lead-2')
  expect(asked(AGAIN).map(({ params }) => [params.slugs, params.lead])).toEqual([[['docs'], 's2']])
})

it.each([
  ['a Mac without these calls', () => refusal('method_not_found', 'Unknown method')],
  ['a card out to one chat', () => null],
  ['parts that could not be read', () => refusal('runtime_error', 'HQ+ is still starting')]
])('%s: the card stays as it was', async (_, reply) => {
  parts = reply
  const tree = await draw(SPLIT)
  expect(labels(tree)).toEqual(['Check again', 'To work', 'Done', 'To chat'])
  expect(said(tree)).toContain('already on its way to a chat')
  expect(button(tree, 'Done').props.disabled).toBe(false)
  expect(asked(AGAIN)).toEqual([])
})

it('a card with one project asks nothing about parts and offers no «several…»', async () => {
  parts = () => null
  const one = JSON.parse(CARD.inbox!.refId!)
  const tree = await draw(cardOf({ route: { ...one.route, projects: [PROJECTS[0]] } }))
  expect(asked(PARTS)).toEqual([])
  expect(labels(tree)).not.toContain('several…')
})

it('while a lead may be taking it nothing else decides the card, and it is let go in the end', async () => {
  parts = () => out('sent', 'waiting')
  const tree = await draw(SPLIT)
  expect(said(tree)).toContain('Docs: waiting for its lead to take it')
  expect(button(tree, 'Done').props.disabled).toBe(true)
  await wait(10_000)
  expect(asked(PARTS)).toHaveLength(2)
  await wait(180_000)
  expect(button(tree, 'Done').props.disabled).toBe(false)
  parts = () => ({ state: 'sent' })
  await wait(10_000)
  expect(settling.hidden(SPLIT)).toBe(true)
  const looks = asked(PARTS).length
  await wait(60_000)
  expect(asked(PARTS)).toHaveLength(looks)
})

it('a lost answer sends nothing twice: the Mac is asked who has it', async () => {
  parts = () => out('sent', 'stopped')
  const tree = await draw(SPLIT)
  again = () => {
    parts = () => refusal('runtime_error', 'busy')
    throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
  }
  await press(tree, 'Send again')
  expect(said(tree)).toContain('Unconfirmed')
  parts = () => out('sent', 'waiting')
  await wait(10_000)
  expect(said(tree)).not.toContain('Unconfirmed')
  expect(said(tree)).toContain('Docs: waiting')
  expect(asked(AGAIN)).toHaveLength(1)
})

it('sent again elsewhere since the last look: Done asks the Mac first, and closes nothing while a lead may be taking it', async () => {
  const done = () => asked('pulse.markInboxDone')
  parts = () => out('sent', 'stopped')
  const tree = await draw(SPLIT)
  parts = () => out('sent', 'waiting')
  await press(tree, 'Done')
  expect(done()).toEqual([])
  expect(settling.hidden(SPLIT)).toBe(false)
  expect(said(tree)).toContain('Docs: waiting')
  expect(button(tree, 'Done').props.disabled).toBe(true)
  await wait(180_000)
  await press(tree, 'Done')
  expect(done()).toHaveLength(1)
})

it('after a lost answer Done closes nothing until the Mac says where the parts stand', async () => {
  parts = () => out('sent', 'stopped')
  const tree = await draw(SPLIT)
  again = () => {
    parts = () => refusal('runtime_error', 'busy')
    throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
  }
  await press(tree, 'Send again')
  await press(tree, 'Done')
  expect(asked('pulse.markInboxDone')).toEqual([])
  expect(settling.hidden(SPLIT)).toBe(false)
  parts = () => out('sent', 'stopped')
  await press(tree, 'Done')
  expect(asked('pulse.markInboxDone')).toHaveLength(1)
})

it('without a link a repeat is refused, then and later', async () => {
  parts = () => out('sent', 'stopped')
  const tree = await draw(SPLIT)
  link = 'reconnecting'
  await press(tree, 'Send again')
  expect(said(tree)).toContain('no connection to your Mac')
  link = 'connected'
  await wait(60_000)
  expect(asked(AGAIN)).toEqual([])
})

it.each([
  [['Acme store', 'Docs'], 'Sent to: Acme store, Docs, as it was before the edit'],
  [undefined, 'The project leads have it as it was before the edit']
])('a card edited meanwhile stays, and says who has the old words: %s', async (names, words) => {
  parts = () => ({ state: 'sent', edited: true, names })
  const tree = await draw(SPLIT)
  expect(settling.hidden(SPLIT)).toBe(false)
  expect(onChanged).toHaveBeenCalled()
  await redraw(tree, cardOf({ text: 'The new words' }))
  expect(said(tree)).toContain(words)
  expect(said(tree)).not.toContain('undefined')
  expect(labels(tree)).toContain('→ Acme store')
})

it('decided otherwise on another device: says why and shows how it stands now', async () => {
  parts = () => out('sent', 'stopped')
  const tree = await draw(SPLIT)
  again = () => {
    parts = () => out('sent', 'sent')
    return { state: 'refused', error: 'Another press chose: Acme store.' }
  }
  await press(tree, 'Send again')
  expect(said(tree)).toContain('Another press chose: Acme store.')
  expect(said(tree)).toContain('Docs: sent')
  expect(labels(tree)).not.toContain('Send again')
})

it('a look begun before the press does not come in over its answer', async () => {
  parts = () => out('stopped', 'waiting')
  const tree = await draw(SPLIT)
  let late = (_reply: unknown): void => {}
  parts = () => new Promise((resolve) => (late = resolve))
  await wait(10_000)
  const old = late
  await press(tree, 'Send again')
  await act(async () => old(out('stopped', 'stopped')))
  expect(said(tree)).toContain('Acme store: sent')
})

it('in a conversation the part answered there is what goes, not the whole card', async () => {
  parts = () => out('sent', 'stopped')
  const talk = {
    ...SPLIT,
    id: 'conversation:1',
    type: 'conversation',
    conversation: { parts: [cardOf({}, { id: 'b2' }), SPLIT] }
  } as unknown as HqPlusCard
  const tree = await draw(talk)
  await press(tree, 'Send again')
  expect(asked(AGAIN).map(({ params }) => params.id)).toEqual(['b1'])
})

const lost = (): never => {
  throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
}
const mark = async (tree: ReactTestRenderer, ...names: string[]) => {
  await press(tree, 'several…')
  for (const name of names) {
    await press(tree, `→ ${name}`)
  }
}

it('several marked projects go with one press, and nothing goes while he marks', async () => {
  parts = () => null
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  expect(button(tree, '→ Docs').props['aria-pressed']).toBe(true)
  await press(tree, '→ Docs')
  expect(button(tree, '→ Docs').props['aria-pressed']).toBe(false)
  expect(button(tree, 'Send to projects').props.disabled).toBe(true)
  await press(tree, '→ Docs')
  expect([...sent(), ...asked(AGAIN)]).toEqual([])
  parts = () => out('sent', 'waiting')
  await press(tree, 'Send to 2 projects', 2)
  expect(asked(AGAIN).map(({ params }) => params)).toEqual([
    { slugs: ['acme-store', 'docs'], id: 'b1', refId: CARD.inbox!.refId }
  ])
  expect(asked(AGAIN)[0].options).toMatchObject({ failWhenDisconnected: true })
  expect(said(tree)).toContain('Docs: waiting for its lead to take it')
  expect(labels(tree)).not.toContain('several…')
  expect(button(tree, 'Done').props.disabled).toBe(true)
  // The next read of the feed says the card is on its way: the parts stay in sight meanwhile.
  parts = () => new Promise(() => {})
  await redraw(tree, SPLIT)
  expect(said(tree)).toContain('Acme store: sent')
  expect(sent()).toEqual([])
})

it('a third project comes from the list, and a fourth cannot be marked', async () => {
  parts = () => null
  const three = [...PROJECTS, project('blog', 'Blog')]
  const route = { ...JSON.parse(CARD.inbox!.refId!).route, projects: three }
  const tree = await draw(cardOf({ route }))
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'other…')
  await press(tree, '→ wiki')
  expect(button(tree, '→ Blog').props.disabled).toBe(true)
  await press(tree, 'Send to 3 projects')
  expect(asked(AGAIN)[0].params.slugs).toEqual(['acme-store', 'docs', 'wiki'])
})

it.each([
  ['method_not_found', 'Unknown method'],
  ['forbidden', 'Not available to mobile'],
  ['runtime_error', 'HQ+ is still starting']
])('a Mac that did not say it knows parts (%s) shows no «several…»', async (code, message) => {
  parts = () => refusal(code, message)
  const tree = await draw()
  await wait(60_000)
  expect(labels(tree)).toEqual(['→ Acme store', '→ Docs', 'other…', 'To work', 'Done', 'To chat'])
  expect(asked(PARTS)).toHaveLength(1)
  await press(tree, '→ Docs')
  expect(sent().map(({ params }) => params.slug)).toEqual(['docs'])
})

it('a refused send keeps the marks and says why', async () => {
  parts = () => null
  again = () => ({ state: 'refused', error: 'docs: no such project.' })
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
  expect(said(tree)).toContain('docs: no such project.')
  expect(button(tree, 'Send to 2 projects').props.disabled).toBe(false)
  expect(button(tree, 'Done').props.disabled).toBe(false)
})

it('a first send with a lost answer holds the card until the Mac says it did not go', async () => {
  parts = () => null
  again = lost
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
  // The Mac may still be getting the parts ready, so an early «no» settles nothing.
  expect(said(tree)).toContain('Unconfirmed')
  expect(button(tree, 'Done').props.disabled).toBe(true)
  expect(button(tree, '→ Docs').props.disabled).toBe(true)
  await wait(40_000)
  expect(said(tree)).toContain('It did not go to any project')
  expect(button(tree, 'Send to 2 projects').props.disabled).toBe(false)
  expect(asked(AGAIN)).toHaveLength(1)
})

it('a first send whose answer was lost shows its parts once the Mac has them', async () => {
  parts = () => null
  again = lost
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
  parts = () => out('sent', 'stopped')
  await wait(10_000)
  expect(said(tree)).toContain('Docs: not sent')
  expect(said(tree)).not.toContain('Unconfirmed')
  expect(button(tree, 'Done').props.disabled).toBe(false)
})

it('a Mac that never answers lets the card go in the end', async () => {
  parts = () => null
  again = () => {
    parts = () => refusal('runtime_error', 'busy')
    throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
  }
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
  await wait(170_000)
  expect(button(tree, 'Done').props.disabled).toBe(true)
  await wait(20_000)
  expect(button(tree, 'Done').props.disabled).toBe(false)
  expect(said(tree)).toContain('Unconfirmed')
})

it('one project and several pressed in one frame: only the first press goes', async () => {
  parts = () => null
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  const several = button(tree, 'Send to 2 projects').props.onClick
  await press(tree, 'several…')
  const one = button(tree, '→ Docs').props.onClick
  await act(async () => {
    several({ detail: 1 })
    one({ detail: 1 })
  })
  expect(asked(AGAIN)).toHaveLength(1)
  expect(sent()).toEqual([])
})

it('one project pressed first keeps several from going after it', async () => {
  parts = () => null
  send = () => WAITING
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  const several = button(tree, 'Send to 2 projects').props.onClick
  await press(tree, 'several…')
  const one = button(tree, '→ Docs').props.onClick
  await act(async () => {
    one({ detail: 1 })
    several({ detail: 1 })
  })
  expect(sent()).toHaveLength(1)
  expect(asked(AGAIN)).toEqual([])
})

it('a newer message in a conversation does not take over the marks of the last one', async () => {
  parts = () => null
  const talk = (part: HqPlusCard) =>
    ({
      ...part,
      id: 'conversation:1',
      type: 'conversation',
      conversation: { parts: [part] }
    }) as unknown as HqPlusCard
  const tree = await draw(talk(CARD))
  await mark(tree, 'Acme store', 'Docs')
  await redraw(tree, talk(cardOf({ text: 'Another request' }, { id: 'b2' })))
  expect(labels(tree)).not.toContain('Send to 2 projects')
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
  expect(asked(AGAIN).map(({ params }) => params.id)).toEqual(['b2'])
})

it('marks made on a message do not go with its edited words', async () => {
  parts = () => null
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  await redraw(tree, cardOf({ text: 'Something else entirely' }))
  expect(labels(tree)).not.toContain('Send to 2 projects')
  expect(labels(tree)).toContain('several…')
})

it('a card opened in another view while its parts go stays held, whatever its words are by then', async () => {
  parts = () => null
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  let answer = (_reply: unknown): void => {}
  again = () => new Promise((resolve) => (answer = resolve))
  await press(tree, 'Send to 2 projects')
  await act(async () => tree.unmount())
  trees = []
  parts = () => new Promise(() => {})
  const other = await draw(cardOf({ text: 'Edited meanwhile' }))
  expect(button(other, 'Done').props.disabled).toBe(true)
  await act(async () => answer(out('sent', 'waiting')))
  expect(said(other)).toContain('Docs: waiting')
  expect(button(other, 'Done').props.disabled).toBe(true)
  await act(async () => other.unmount())
  trees = []
  expect(button(await draw(), 'Done').props.disabled).toBe(true)
})

it('a lost answer holds the card in another view too', async () => {
  parts = () => null
  again = lost
  const tree = await draw()
  await mark(tree, 'Acme store', 'Docs')
  await press(tree, 'Send to 2 projects')
  await act(async () => tree.unmount())
  trees = []
  const other = await draw()
  expect(button(other, 'Done').props.disabled).toBe(true)
  await wait(40_000)
  expect(button(other, 'Done').props.disabled).toBe(false)
})

it('says it all in English and Russian', () => {
  const pairs = [
    [en.projectSend, ru.projectSend],
    [en.auto.hqPlus.parts, ru.auto.hqPlus.parts]
  ]
  const slots = (line: string) => line.match(/\{\{\w+\}\}/g) ?? []
  for (const [ours, theirs] of pairs) {
    expect(Object.keys(theirs)).toEqual(Object.keys(ours))
    for (const [key, line] of Object.entries(ours)) {
      const other = Object.entries(theirs).find(([name]) => name === key)![1]
      expect(slots(other), key).toEqual(slots(line))
      expect(other, key).not.toBe(line)
    }
  }
})
