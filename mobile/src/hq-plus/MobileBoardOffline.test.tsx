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
import { markRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'

const { NOW, stub } = vi.hoisted(() => ({
  NOW: 1_800_000_000_000,
  stub: {
    hostId: 'mac',
    workId: undefined as string | undefined,
    spaces: [] as unknown[],
    data: null as unknown,
    client: null as unknown
  }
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
vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ hostId: stub.hostId, workId: stub.workId })
}))
vi.mock('../navigation/route-handoff', () => ({ useRouteHandoff: () => ({ push: () => {} }) }))
vi.mock('../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: stub.client })
}))
// Why: chat lines pull in the whole markdown viewer, which wants a real React Native.
vi.mock('./MobileHqPlusLine', () => ({ MobileHqPlusChatLine: () => null }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))
vi.mock('../hq/MobileHqChatList', () => ({
  hqChatSessionHref: () => null,
  hqChatInitials: () => 'A'
}))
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
vi.mock('./MobileHqProgress', () => ({ MobileHqProgress: () => null }))
vi.mock('./MobileHqPlusMap', () => ({ MobileHqPlusMap: 'Map' }))
vi.mock('./MobileHqPlusMapChats', () => ({
  MobileHqPlusMapChats: () => null,
  HQP_CHAT_STATE_COLOR: {}
}))
vi.mock('./MobileBoard', () => ({ MobileBoard: ({ header }: { header: ReactNode }) => header }))
vi.mock('./MobileBoardChats', () => ({ BoardChats: () => null }))
vi.mock('./MobileHeadquartersOverview', () => ({ MobileHeadquartersOverview: () => null }))

import { HQ_JOB_UNDO } from '../../../src/shared/hq-journal'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import { HqpCardSettling } from './hqp-card-settling'
import { MobileHqPlusCard } from './MobileHqPlusCard'
import { MobileHqPlusScreen } from './MobileHqPlusScreen'

const OFFLINE = 'Not sent: no connection to your Mac.'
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
const watchers = new Set<(state: ConnectionState) => void>()
let link: ConnectionState
/** What the page still believes of the link; the shell may know better. */
let believed: ConnectionState | null
let held: { draftId: string; room: null; title: string }[]
let answer: (call: Call) => unknown
const client = {
  getState: () => believed ?? link,
  onStateChange: (watcher: (state: ConnectionState) => void) => {
    watchers.add(watcher)
    return () => watchers.delete(watcher)
  },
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
    watchers.forEach((watcher) => watcher(link))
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
      spaces: stub.spaces,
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
const drawn = (label: string) =>
  tree.root.findAll(
    (node) => node.type === 'button' && (node.props['aria-label'] ?? words(node).trim()) === label
  )
const found = (type: string, label: string) =>
  tree.root.findAll((node) => String(node.type) === type && node.props.accessibilityLabel === label)
/** The first copy: the Board may show one card in its column and in its project. */
const press = (label: string, times = 1) =>
  act(async () => {
    // An idle copy first: a closed one may stand beside it.
    const button = [...found('Pressable', label), ...drawn(label)].find(
      (node) => !node.props.disabled
    )
    if (!button) {
      throw new Error(`no button: ${label}`)
    }
    for (let n = 0; n < times; n++) {
      ;(button.props.onPress ?? button.props.onClick)({ detail: 1 })
    }
  })
const fields = (label: string) =>
  tree.root.findAll((node) => node.type === 'textarea' && node.props['aria-label'] === label)
/** Unfolds the question's row unless its card is drawn already. */
const field = async (label = 'Answer this chat') => {
  if (!fields(label).length) {
    await act(async () => {
      const [row] = tree.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          String(node.props.accessibilityLabel).includes('Which till first?')
      )
      row.props.onPress()
    })
  }
  return fields(label)[0]
}
const type = async (text: string, label?: string) => {
  const input = await field(label)
  await act(async () => input.props.onChange({ target: { value: text } }))
}
const layout = (next: string) =>
  act(async () => tree.root.find((n) => String(n.type) === 'Header').props.onLayout(next))
const editor = () => tree.root.findAll((node) => node.props['aria-label'] === 'Text to send')[0]

let hosts = 0
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  // Why a new one: what a Mac was already sent outlives the screen.
  stub.hostId = `mac-${++hosts}`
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

it('a card picked under a work link opens the room it is in', async () => {
  vi.stubGlobal('document', {
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  stub.spaces = ['acme', 'beta'].map((slug) => ({ slug, name: slug, projects: [], repoIds: [] }))
  const header = () => tree.root.find((n) => String(n.type) === 'Header').props
  const drawer = () => tree.root.find((n) => String(n.type) === 'Drawer').props
  const lost = { ...question, id: 'e-lost', workspace: '_unassigned', sessionId: 'chat-b' }
  const feed = read({ entries: [question, lost] })
  const rooms: unknown[] = []
  for (const [id, chosen] of [
    ['e-q', 'beta'],
    ['e-q', 'acme'],
    ['e-lost', 'beta']
  ]) {
    await show(feed)
    await act(async () => header().onRoom(chosen))
    act(() => tree.unmount())
    tree = undefined as unknown as ReactTestRenderer
    stub.workId = '11111111-1111-4111-8111-111111111111'
    await show(feed)
    expect(drawer().waiting.map((card: HqPlusCard) => card.id)).toContain(id)
    await act(async () => drawer().onPickCard(id))
    rooms.push(header().room)
    stub.workId = undefined
  }
  await act(async () => header().onRoom(null))
  act(() => tree.unmount())
  tree = undefined as unknown as ReactTestRenderer
  stub.spaces = []
  vi.unstubAllGlobals()
  expect(rooms).toEqual(['acme', 'acme', null])
})

it('an approval pressed on the Board without a link is refused, not sent when the link returns', async () => {
  await show(read({ entries: [approval.entry], inbox: [approval.bell] }))
  drop()
  await press('Approve', 2)
  expect(words()).toContain('Reply to Ann')
  await back()
  expect(decisions()).toEqual([])
  expect(words()).toContain(OFFLINE)
  await press('Approve', 2)
  expect(decisions()).toEqual([{ action: 'approve' }])
})

it('an approval from the project panel on the Map is refused the same way', async () => {
  await show(read({ entries: [approval.entry], inbox: [approval.bell] }))
  await layout('map')
  await act(async () =>
    tree.root.find((n) => String(n.type) === 'Map').props.onProject('all', 'store')
  )
  drop()
  await press('Approve')
  await back()
  expect(decisions()).toEqual([])
  expect(words()).toContain(OFFLINE)
})

it('an edited text and a rejection outlive a press without a link', async () => {
  await show(read({ entries: [approval.entry], inbox: [approval.bell] }))
  await press('Edit')
  await act(async () => editor().props.onChange({ target: { value: 'Hello Ann, tomorrow' } }))
  drop()
  await press('Send edited')
  expect(editor().props.value).toBe('Hello Ann, tomorrow')
  expect(words()).toContain(OFFLINE)
  await back()
  expect(decisions()).toEqual([])
  await press('Send edited')
  expect(decisions()).toEqual([{ action: 'edit', text: 'Hello Ann, tomorrow' }])
})

it('a rejection pressed without a link is refused, not sent later', async () => {
  await show(read({ entries: [approval.entry], inbox: [approval.bell] }))
  drop()
  await press('Reject', 2)
  await back()
  expect(decisions()).toEqual([])
  expect(words()).toContain(OFFLINE)
  await press('Reject', 2)
  expect(decisions()).toEqual([{ action: 'reject' }])
})

it('a held message with no card of its own is refused without a link too', async () => {
  held = [{ draftId: 'd9', room: null, title: 'Post to the store channel' }]
  await show(read({}))
  drop()
  await press('Approve', 2)
  await back()
  expect(decisions()).toEqual([])
  expect(words()).toContain(OFFLINE)
  expect(words()).toContain('Post to the store channel')
})

it('an answer to a chat pressed without a link stays typed and is not sent later', async () => {
  await show(read({ entries: [question] }))
  await type('The left one')
  drop()
  await press('Send', 2)
  await back()
  expect(messages()).toEqual([])
  expect((await field()).props.value).toBe('The left one')
  expect(words()).toContain(OFFLINE)
  await press('Send', 2)
  expect(messages()).toEqual(['The left one'])
})

it('a page that has not heard of the lost link gets the same refusal from the shell', async () => {
  await show(read({ entries: [question] }))
  await type('The left one')
  believed = 'connected'
  drop()
  await press('Send')
  await back()
  expect(messages()).toEqual([])
  expect((await field()).props.value).toBe('The left one')
  expect(words()).toContain(OFFLINE)
  expect(words()).not.toContain('chat.send')
})

it('an answer whose fate is unknown says so in words and stays typed', async () => {
  await show(read({ entries: [question] }))
  await type('The left one')
  const before = answer
  answer = (call) => {
    if (call.method === 'chat.send') {
      throw markRpcDeliveryUnknown(new Error('Connection closed'))
    }
    return before(call)
  }
  await press('Send')
  expect((await field()).props.value).toBe('The left one')
  expect(words()).toContain('Unconfirmed: no answer from your Mac.')
  expect(words()).not.toContain('Connection closed')
  expect(words()).not.toContain(OFFLINE)
})

it('an answer the chat has taken is not called unsent when the link drops before its done mark', async () => {
  const asked = bell({
    id: 'i-q',
    kind: 'chat-needs-decision',
    refKind: question.refKind,
    refId: question.refId,
    dedupeKey: 'q',
    title: question.title
  })
  const linked = { ...question, refKind: 'inbox', refId: 'i-q' }
  await show(read({ entries: [linked], inbox: [asked] }))
  await type('The left one')
  const before = answer
  answer = (call) => {
    if (call.method === 'chat.send') {
      drop()
    }
    return before(call)
  }
  await press('Send')
  expect(words()).not.toContain(OFFLINE)
  await back()
  expect(messages()).toEqual(['The left one'])
  expect(words()).not.toContain(OFFLINE)
})

it('an answer the chat has taken is not offered again when its done mark fails', async () => {
  const asked = bell({
    id: 'i-q',
    kind: 'chat-needs-decision',
    refKind: question.refKind,
    refId: question.refId,
    dedupeKey: 'q',
    title: question.title
  })
  const linked = { ...question, refKind: 'inbox', refId: 'i-q' }
  await show(read({ entries: [linked], inbox: [asked] }))
  await type('The left one')
  const before = answer
  answer = (call) => {
    if (call.method === 'pulse.markInboxDone') {
      throw new Error('Client suspended')
    }
    return before(call)
  }
  await press('Send')
  expect(messages()).toEqual(['The left one'])
  expect(words()).not.toContain(OFFLINE)
  expect(words()).not.toContain('Which till first?')
})

it('a review asked for without a link opens once the link is back', async () => {
  drop()
  await show(read({ entries: [approval.entry], inbox: [approval.bell] }))
  expect(words()).not.toContain('Hello Ann')
  await back()
  expect(words()).toContain('Hello Ann')
})

it('an answer to a job keeps its five minutes', async () => {
  const job = entry({
    id: 'e-job',
    kind: 'job.report',
    needs: 'owner:decision',
    address: 'jobs/till',
    refKind: 'job',
    refId: 'till-check',
    title: 'Which till first?',
    body: 'Which till first?'
  })
  await show(read({ entries: [job] }))
  await type('The left one', 'Answer this job')
  await press('Send')
  expect(sent.find((call) => call.method === 'hq.jobReply')?.options).toMatchObject({
    timeoutMs: 300_000,
    failWhenDisconnected: true
  })
})

it('a decided card leaves the Board at once and comes back only when refused', async () => {
  const open = () => read({ entries: [approval.entry], inbox: [approval.bell] })
  await show(open())
  const replies: ((value: unknown) => void)[] = []
  const before = answer
  answer = (call) =>
    call.params?.kind === 'decide' ? new Promise((resolve) => replies.push(resolve)) : before(call)
  await press('Approve', 2)
  // Neither as its card nor as a held message the Mac still lists.
  expect(words()).not.toContain('Reply to Ann')
  await act(async () => replies[0]({ kind: 'changed', why: 'mac-only' }))
  expect(words()).toContain('Reply to Ann')
  expect(words()).toContain('Open it on the Mac.')
  await press('Approve')
  await act(async () => replies[1]({ kind: 'saved' }))
  await show(open())
  expect(words()).not.toContain('Reply to Ann')
  expect(decisions()).toHaveLength(2)
})

it('an answered talk leaves with all its parts and returns when it asks something new', async () => {
  const thread = 'slack:C0STORE:1793000000.000100'
  const ask = (id: string, ts: string, text: string, at: number) =>
    bell({
      id,
      kind: 'hq-intake',
      title: `Ann: ${text}`,
      createdAt: at,
      refId: JSON.stringify({
        channel: 'C0STORE',
        ts,
        threadTs: '1793000000.000100',
        author: 'Ann',
        venue: 'channel',
        text: `Ann: ${text}`,
        conversationId: 'c-1',
        at,
        summary: text
      }),
      actions: [{ id: 'intake-open', label: 'To work' }]
    })
  const first = ask('i-1', '1793000000.000100', 'the till is stuck', NOW - 3000)
  const second = ask('i-2', '1793000002.000100', 'the printer too', NOW - 2000)
  const talk = (asks: PulseInboxItem[]) =>
    read({
      inbox: asks,
      ledger: {
        waitingPlaces: {},
        conversations: [
          {
            id: 'c-1',
            key: thread,
            project: 'store',
            projectHow: 'model',
            title: 'Ann and the till',
            state: 'you',
            lastAt: asks.at(-1)!.createdAt,
            sessionId: null,
            messages: asks.map((item) => ({
              direction: 'in' as const,
              author: 'Ann',
              text: item.title,
              link: null,
              at: item.createdAt
            }))
          }
        ]
      }
    })
  held = []
  await show(talk([first, second]))
  const rows = () =>
    tree.root.findAll(
      (n) => String(n.type) === 'Pressable' && /Ann/.test(String(n.props.accessibilityLabel))
    )
  await act(async () => rows()[0].props.onPress())
  await press('Done')
  expect(sent.flatMap((call) => call.params?.id ?? [])).toEqual(['i-2'])
  expect(words()).not.toContain('Ann')
  await show(talk([first, second]))
  expect(words()).not.toContain('Ann')
  // Its other part, older than the answered one, is an ask of its own.
  const settled = { ...second, doneAt: NOW, doneAction: 'done' }
  await show(talk([first, settled]))
  expect(words()).toContain('Ann')
  await press('Done')
  await show(talk([first, settled]))
  expect(words()).not.toContain('Ann')
  const third = ask('i-3', '1793000004.000100', 'and the door', NOW + 1000)
  await show(talk([first, settled, third]))
  expect(words()).toContain('Ann')
})

it('Undo on a job card works at once after its answer, and is refused without a link', async () => {
  const job = {
    kind: 'card',
    id: 'e-job',
    at: NOW,
    room: 'acme',
    project: 'store',
    address: 'jobs/till',
    sessionId: null,
    type: 'move',
    title: 'Till rule',
    body: null,
    report: { done: 'Counted', found: null, next: null, ask: null, learned: 'Left till first' },
    open: true,
    done: null,
    job: 'till-check',
    entry: entry({ id: 'e-job', kind: 'job.report', refKind: 'job', refId: 'till-check' }),
    inbox: null
  } as unknown as HqPlusCard
  const settling = new HqpCardSettling()
  const answered = settling.of(job, client)
  answered.begin()
  answered.end(null)
  const ctx = {
    client,
    hqPath: null,
    colorOf: () => '#888888',
    chatOf: () => null,
    openChat: () => {},
    openLink: () => {},
    openReport: () => {},
    onChanged: () => {},
    settling
  }
  await act(async () => {
    tree = create(
      createElement(MobileHqPlusCard, { card: { ...job, open: false }, flash: false, ctx })
    )
  })
  await act(async () => tree.root.find((n) => n.type === 'button').props.onClick())
  const undone = () =>
    sent.filter((call) => call.method === 'hq.jobReply').map((call) => call.params.text)
  drop()
  await press('Undo')
  await back()
  expect(undone()).toEqual([])
  expect(words()).toContain(OFFLINE)
  await press('Undo')
  expect(undone()).toEqual([HQ_JOB_UNDO])
  tree.unmount()
  tree = undefined as unknown as ReactTestRenderer
})

it('a report accepted before Back is not accepted again after it, and its refusal still shows', async () => {
  const usual = answer
  let refuse = (_error: string): void => {}
  answer = (call) =>
    call.method === 'hqProjects.wikiPage'
      ? { ok: true, markdown: '## Decide\n\n| 1 | a rule |\n| 2 | a card |\n' }
      : call.method === 'hqProjects.reportDecisionsOnDesktop'
        ? new Promise((resolve) => {
            refuse = (error) => resolve({ ok: false, error })
          })
        : usual(call)
  const feed = read({
    inbox: [bell({ id: 'i-rp', kind: 'hq-report', title: 'New report', refId: 'daily/1.md' })]
  })
  const unfold = () =>
    act(async () => {
      const row = tree.root
        .findAll((node) => String(node.type) === 'Pressable')
        .find((node) => words(node).includes('New report'))
      row?.props.onPress()
    })
  const accepted = () =>
    sent.filter((call) => call.method === 'hqProjects.reportDecisionsOnDesktop').length
  await show(feed)
  await unfold()
  await press('Accept 1, 2')
  await act(async () => tree.unmount())
  tree = undefined as unknown as ReactTestRenderer
  await show(feed)
  await unfold()
  for (const button of drawn('Accept 1, 2')) {
    await act(async () => button.props.onClick({ detail: 1 }))
  }
  expect(accepted()).toBe(1)
  await act(async () => refuse('no open window'))
  if (!drawn('Accept 1, 2').length) {
    await unfold()
  }
  expect(words()).toContain('no open window')
  await press('Accept 1, 2')
  expect(accepted()).toBe(2)
})
