// Custom build (phone-hq-cards): the voice prompt and a report's decisions over a link that comes and goes.
// The stub queues a request made without a link and sends it once the link is back, as the real client does.
import { createElement, type ReactElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    visible ? children : null
}))
vi.mock('../components/markdown/MobileMarkdown', () => ({ MobileMarkdown: () => null }))

import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import { MobileHqReportsPage } from './MobileHqReportsPage'
import { closeMobileVoicePrompt, offerMobileVoicePrompt } from './mobile-voice-prompt'
import { MobileVoicePromptSheet } from './MobileVoicePromptSheet'

const NOT_SENT = 'Not sent: no connection to your Mac.'
const REPORT = 'daily/2027-01-15.md'

type Call = { method: string; params: { text?: string } }
/** What reached the Mac. */
const sent: Call[] = []
let queued: (() => void)[] = []
let linked: boolean
let answer: (method: string) => unknown
const stub = {
  onStateChange: () => () => {},
  getState: () => (linked ? 'connected' : 'reconnecting'),
  sendRequest: async (method: string, params: Call['params'], options?: SendRequestOptions) => {
    if (!linked) {
      if (options?.failWhenDisconnected) {
        throw new Error(`Not connected: ${method}`)
      }
      await new Promise<void>((resolve) => queued.push(resolve))
    }
    sent.push({ method, params })
    return { id: '1', ok: true, result: await answer(method) }
  }
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these screens only call sendRequest.
const client = stub as unknown as RpcClient
const showToast = vi.fn()

let tree: ReactTestRenderer
const show = (element: ReactElement) =>
  act(async () => {
    tree = create(element)
  })
const words = () => JSON.stringify(tree.toJSON())
const field = (label: string) =>
  tree.root.find((n) => String(n.type) === 'TextInput' && n.props.accessibilityLabel === label)
const type = (label: string, text: string) => act(async () => field(label).props.onChangeText(text))
const press = (label: string) =>
  act(async () => {
    tree.root.findByProps({ accessibilityLabel: label }).props.onPress()
  })
const back = () =>
  act(async () => {
    linked = true
    queued.splice(0).forEach((go) => go())
  })
const reached = (method: string) =>
  sent.filter((call) => call.method === method).map((call) => call.params.text)
/** The Mac may have acted; the link went before it said so. */
const loseReplyOf = (lost: string) => {
  const usual = answer
  answer = (method) => {
    if (method === lost) {
      throw markRpcDeliveryUnknown(new Error('Connection closed'))
    }
    return usual(method)
  }
}

const say = async (text: string) => {
  await show(createElement(MobileVoicePromptSheet, { client, showToast }))
  await act(async () => offerMobileVoicePrompt(client, text, () => {}))
}
const openReport = () =>
  show(createElement(MobileHqReportsPage, { client, path: REPORT, onOpen: () => {} }))

beforeEach(() => {
  vi.useFakeTimers()
  sent.length = 0
  queued = []
  linked = true
  answer = (method) => {
    switch (method) {
      case 'hqProjects.settings':
        return { hqVoicePromptsEnabled: true }
      case 'hqProjects.voiceRewrite':
        return { ok: true, text: 'Fix the till' }
      case 'hqProjects.reports':
        return { ok: true, reports: [{ path: REPORT, folder: 'daily', title: 'Friday', at: 0 }] }
      default:
        return { ok: true, markdown: '' }
    }
  }
})
afterEach(() => {
  act(() => {
    closeMobileVoicePrompt()
    tree.unmount()
  })
  showToast.mockReset()
  vi.useRealTimers()
})

it.each([
  ['в кликап почини кассу', 'Create in ClickUp', 'hqProjects.createVoiceTask'],
  ['идея почини кассу', 'Save to HQ ideas', 'hqProjects.saveIdea']
])(
  'a voice prompt sent without a link is refused and keeps its text: %s',
  async (said, button, method) => {
    await say(said)
    await type('Text to insert', 'Fix the till today')
    linked = false
    await press(button)
    await back()
    expect(reached(method)).toEqual([])
    expect(words()).toContain(NOT_SENT)
    expect(field('Text to insert').props.value).toBe('Fix the till today')
    await press(button)
    expect(reached(method)).toEqual(['Fix the till today'])
    expect(tree.toJSON()).toBeNull()
  }
)

it('a voice prompt whose answer was lost says unconfirmed and keeps its text', async () => {
  await say('в кликап почини кассу')
  loseReplyOf('hqProjects.createVoiceTask')
  await press('Create in ClickUp')
  expect(words()).toContain('Unconfirmed')
  expect(words()).not.toContain('Connection closed')
  expect(words()).not.toContain('Not sent')
  expect(field('Text to insert').props.value).toBe('Fix the till')
})

it('a rewrite the link cut short can be asked for again', async () => {
  const usual = answer
  loseReplyOf('hqProjects.voiceRewrite')
  await say('в кликап почини кассу')
  answer = usual
  await press('Try again')
  await press('Create in ClickUp')
  expect(reached('hqProjects.createVoiceTask')).toEqual(['Fix the till'])
})

it('words dictated as the link drops are inserted at once, not when it returns', async () => {
  const insert = vi.fn()
  await show(createElement(MobileVoicePromptSheet, { client, showToast }))
  linked = false
  await act(async () => void offerMobileVoicePrompt(client, 'почини кассу', insert))
  expect(insert).toHaveBeenCalledExactlyOnceWith('почини кассу')
})

it('report decisions sent without a link are refused and keep their text', async () => {
  await openReport()
  await type('Decisions on this report', '1 yes, 2 no')
  linked = false
  await press('Send decisions')
  await back()
  expect(reached('hqProjects.reportDecisionsOnDesktop')).toEqual([])
  expect(words()).toContain(NOT_SENT)
  expect(field('Decisions on this report').props.value).toBe('1 yes, 2 no')
  await press('Send decisions')
  expect(reached('hqProjects.reportDecisionsOnDesktop')).toEqual(['1 yes, 2 no'])
  expect(field('Decisions on this report').props.value).toBe('')
})

it('a failed reread of the reports keeps the open one and what was typed on it', async () => {
  await openReport()
  await type('Decisions on this report', '1 yes, 2 no')
  loseReplyOf('hqProjects.reports')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(field('Decisions on this report').props.value).toBe('1 yes, 2 no')
})

it('reports opened without a link are read once it is back', async () => {
  linked = false
  await openReport()
  await back()
  expect(field('Decisions on this report').props.value).toBe('')
})
