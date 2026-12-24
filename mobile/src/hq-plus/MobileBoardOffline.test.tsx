// Custom build (phone-hq-cards): the whole HQ+ screen over a link that comes and goes. The stub queues a
// request made without a link and sends it once the link is back, as the real client does.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HqJournalEntry } from '../../../src/shared/hq-journal'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { PulseInboxItem } from '../../../src/shared/pulse-types'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'

const { NOW, stub } = vi.hoisted(() => ({
  NOW: 1_800_000_000_000,
  stub: { data: null as unknown, client: null as unknown }
}))

vi.mock('react-native', () => ({
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  RefreshControl: 'RefreshControl',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View'
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('lucide-react-native', () => new Proxy({}, { get: () => 'Icon', has: () => true }))
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ hostId: 'mac' }) }))
vi.mock('../navigation/route-handoff', () => ({ useRouteHandoff: () => ({ push: () => {} }) }))
vi.mock('../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: stub.client })
}))
// Why: chat lines pull in the whole markdown viewer, which wants a real React Native.
vi.mock('./MobileHqPlusLine', () => ({ MobileHqPlusChatLine: () => null }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))
vi.mock('../hq/MobileHqChatList', () => ({ hqChatSessionHref: () => null, hqChatInitials: () => 'A' }))
vi.mock('../hq/MobileVoicePromptSheet', () => ({ MobileVoicePromptSheet: () => null }))
vi.mock('./use-hq-plus-phone-data', () => ({ useHqPlusPhoneData: () => stub.data }))
vi.mock('./use-hq-plus-phone-links', () => ({ useHqPlusPhoneLinks: () => () => {} }))
vi.mock('./hq-plus-mac-palette-choice', () => ({
  useHqpMacPaletteRead: () => {},
  useHqpMacPalette: () => 'graphite',
  useHqpMacDecor: () => 'plain'
}))
vi.mock('./MobileHqPlusGround', () => ({
  MobileHqPlusGround: ({ children }: { children: ReactNode }) => children
}))
vi.mock('./MobileHqPlusHeader', () => ({ MobileHqPlusHeader: 'Header' }))
vi.mock('./MobileHqPlusComposer', () => ({ MobileHqPlusComposer: () => null }))
vi.mock('./MobileHqPlusDrawer', () => ({ MobileHqPlusDrawer: 'Drawer' }))
vi.mock('./MobileHqPlusPanel', () => ({ MobileHqPlusPanel: () => null }))
vi.mock('./MobileHqPlusLinkSheet', () => ({ MobileHqPlusLinkSheet: () => null }))
vi.mock('./MobileHqPlusMap', () => ({ MobileHqPlusMap: 'Map' }))
vi.mock('./MobileHqPlusMapChats', () => ({
  MobileHqPlusMapChats: () => null,
  HQP_CHAT_STATE_COLOR: {}
}))
vi.mock('./MobileBoard', () => ({ MobileBoard: ({ header }: { header: ReactNode }) => header }))
vi.mock('./MobileBoardChats', () => ({ BoardChats: () => null }))
vi.mock('./MobileHeadquartersOverview', () => ({ MobileHeadquartersOverview: () => null }))

import { MobileHqPlusScreen } from './MobileHqPlusScreen'

const OFFLINE = 'Not sent: no connection to your Mac.'
const REVIEW = 'Review outgoing action'
const entry = (over: Partial<HqJournalEntry> & { id: string; kind: string }): HqJournalEntry => ({
  at: NOW,
  workspace: 'acme',
  project: 'store',
  address: null,
  sessionId: null,
  personId: null,
  title: '',
  body: null,
  needs: 'owner:approve',
  status: 'open',
  replyTo: null,
  refKind: null,
  refId: null,
  links: [],
  source: 'test',
  dedupeKey: null,
  ...over
})
const bell = (over: Partial<PulseInboxItem> & { id: string; kind: string }): PulseInboxItem => ({
  title: '',
  body: null,
  urgency: 'normal',
  refKind: null,
  refId: null,
  actions: [],
  dedupeKey: null,
  createdAt: NOW,
  readAt: null,
  doneAt: null,
  doneAction: null,
  ...over
})
const approval = {
  entry: entry({
    id: 'e-d1',
    kind: 'approve.request',
    refKind: 'draft',
    refId: 'd1',
    title: 'Reply to Ann'
  }),
  bell: bell({ id: 'i-d1', kind: 'outgoing-approval', refId: 'd1', title: 'Reply to Ann' })
}
const question = entry({
  id: 'e-q',
  kind: 'chat.report',
  needs: 'owner:decision',
  address: 'store/till',
  sessionId: 'chat-a',
  title: 'Which till first?',
  body: 'Which till first?'
})
const read = (over: Partial<HqFeedResult>): HqFeedResult => ({
  entries: [],
  sessions: [],
  inbox: [],
  now: NOW,
  headquarters: { room: null, cards: [] },
  ...over
})

type Call = { method: string; params: Record<string, unknown>; options?: SendRequestOptions }
/** What reached the Mac. */
const sent: Call[] = []
let queued: (() => void)[] = []
let link: ConnectionState
/** What the page still believes of the link; the shell may know better. */
let believed: ConnectionState | null
let held: { draftId: string; room: null; title: string }[]
let answer: (call: Call) => unknown
const client = {
  getState: () => believed ?? link,
  sendRequest: async (method: string, params: Call['params'], options?: SendRequestOptions) => {
    if (link !== 'connected') {
      if (options?.failWhenDisconnected) {
        throw new Error(`Not connected: ${method}`)
      }
      await new Promise<void>((resolve) => queued.push(resolve))
    }
    const call = { method, params, options }
    sent.push(call)
    return { id: '1', ok: true, result: await answer(call) }
  }
} as unknown as RpcClient
const drop = () => {
  link = 'reconnecting'
}
const back = () =>
  act(async () => {
    link = 'connected'
    queued.splice(0).forEach((go) => go())
  })
const decisions = () =>
  sent.flatMap((call) => (call.params?.kind === 'decide' ? [call.params.reply] : []))
const messages = () => sent.filter((call) => call.method === 'chat.send').map((c) => c.params.text)

let tree: ReactTestRenderer
const reload = vi.fn()
const show = (feed: HqFeedResult) =>
  act(async () => {
    stub.data = {
      feed,
      day: feed,
      dayFailed: false,
      spaces: [],
      chats: [],
      board: null,
      chatsLoading: false,
      pulse: null,
      error: null,
      loading: false,
      reload,
      closing: { begin: () => () => {} }
    }
    const next = createElement(MobileHqPlusScreen)
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next)
    }
  })
const words = (node: ReactTestInstance | string = tree.root): string =>
  typeof node === 'string' ? node : node.children.map(words).join(' ')
const found = (type: string, label: string) =>
  tree.root.findAll(
    (node) => String(node.type) === type && node.props.accessibilityLabel === label
  )
/** The first copy: the Board may show one card in its column and in its project. */
const press = (label: string, times = 1) =>
  act(async () => {
    const [button] = found('Pressable', label)
    expect(button, label).toBeTruthy()
    for (let n = 0; n < times; n++) {
      button.props.onPress()
    }
  })
const field = () => found('TextInput', 'Answer this chat')[0]
const layout = (next: string) =>
  act(async () => tree.root.find((n) => String(n.type) === 'Header').props.onLayout(next))
const review = async (choice: string) => {
  await press(REVIEW)
  await press(choice)
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  sent.length = 0
  queued = []
  link = 'connected'
  believed = null
  held = [{ draftId: 'd1', room: null, title: 'Reply to Ann' }]
  reload.mockClear()
  answer = ({ params }) =>
    params?.kind === 'list'
      ? { kind: 'list', items: held }
      : params?.kind === 'preview'
        ? {
            kind: 'preview',
            preview: {
              draftId: params.draftId,
              room: null,
              title: 'Slack message',
              body: 'Hello Ann',
              target: '#store',
              thread: null,
              editable: true,
              expires: NOW,
              token: 't'.repeat(64),
              work: null
            }
          }
        : params?.kind === 'decide'
          ? { kind: 'saved' }
          : {}
  if (tree) {
    await layout('board')
    act(() => tree.unmount())
  }
  tree = undefined as unknown as ReactTestRenderer
  stub.client = client
})

it('an approval pressed on the Board without a link is refused, not sent when the link returns', async () => {
  await show(read({ entries: [approval.entry], inbox: [approval.bell] }))
  await review('Approve')
  drop()
  await press('Confirm approval', 2)
  expect(words()).toContain('Reply to Ann')
  await back()
  expect(decisions()).toEqual([])
  expect(words()).toContain(OFFLINE)
  await press('Confirm approval', 2)
  expect(decisions()).toEqual([{ action: 'approve' }])
})
