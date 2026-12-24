// Custom build (phone-hq-cards): real cards, review and replies on the HQ view; only the Mac is a stub.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { HeadquartersCard } from '../../../src/shared/hq-headquarters'
import type { HqJournalEntry } from '../../../src/shared/hq-journal'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { PulseInboxItem } from '../../../src/shared/pulse-types'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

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
vi.mock('lucide-react-native', () => ({
  Activity: 'Icon',
  Bell: 'Icon',
  Bot: 'Icon',
  ChevronDown: 'Icon',
  ChevronLeft: 'Icon',
  ChevronRight: 'Icon',
  CircleCheck: 'Icon',
  CircleDashed: 'Icon',
  CircleQuestionMark: 'Icon',
  CircleStop: 'Icon',
  Clock3: 'Icon',
  FolderKanban: 'Icon',
  Inbox: 'Icon',
  Layers: 'Icon',
  Search: 'Icon',
  Target: 'Icon',
  UserX: 'Icon',
  X: 'Icon'
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'dark' }))
vi.mock('./MobileBoardBlocks', () => ({ MobileBoardBlocks: () => null }))
vi.mock('./hq-overview-phone-theme', () => ({
  useOverviewPalette: () => ({
    marks: [{}],
    status: new Proxy({}, { get: () => ({ fg: '', soft: '' }) })
  })
}))
vi.mock('./hq-plus-phone-feed', () => ({ hqPlusPhoneChatSession: () => null }))
vi.mock('./MobileBoard', () => ({ MobileBoard: () => null }))
vi.mock('./MobileBoardChats', () => ({ BoardChats: () => null }))

import { MobileHeadquarters } from './MobileHeadquarters'
import { HqpCardSettling } from './hqp-card-settling'

const NOW = 1_800_000_000_000
const work = (over: Partial<HeadquartersCard>): HeadquartersCard => ({
  workId: 'plan:till',
  revision: 0,
  room: null,
  project: 'store',
  title: 'Till check',
  goal: '',
  origin: 'Plan',
  plan: null,
  lead: 'chat-a',
  worktreeId: null,
  address: null,
  members: ['chat-a'],
  closed: false,
  review: false,
  state: 'going',
  finished: 0,
  total: 0,
  next: '',
  decision: '',
  at: NOW,
  questions: [],
  decisions: [],
  ...over
})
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
const approval = (draft: string, title: string) => ({
  entry: entry({
    id: `e-${draft}`,
    kind: 'approve.request',
    refKind: 'draft',
    refId: draft,
    title
  }),
  bell: bell({ id: `i-${draft}`, kind: 'outgoing-approval', refId: draft, title })
})
const feed = (over: Partial<HqFeedResult> = {}, cards = [work({})]): HqFeedResult => ({
  entries: [],
  sessions: [],
  inbox: [],
  now: NOW,
  headquarters: { room: null, cards },
  ...over
})

const TOKEN = 't'.repeat(64)
const preview = (draftId: string) => ({
  kind: 'preview',
  preview: {
    draftId,
    room: null,
    title: 'Slack message',
    body: 'Hello Ann',
    target: '#store',
    thread: null,
    editable: true,
    expires: NOW,
    token: TOKEN,
    work: null
  }
})
type Call = { method: string; params: Record<string, unknown> }
const calls: Call[] = []
let answer: (call: Call) => unknown
let link: ConnectionState = 'connected'
const client = {
  getState: () => link,
  sendRequest: async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params })
    return { id: '1', ok: true, result: await answer({ method, params }) }
  }
} as unknown as RpcClient
const decisions = () =>
  calls.flatMap((call) => (call.params?.kind === 'decide' ? [call.params] : []))

let settling: HqpCardSettling
const onRefresh = vi.fn()
const screen = (data: HqFeedResult | null, focusCard?: string) =>
  createElement(MobileHeadquarters, {
    client,
    feed: data,
    focusCard,
    room: null,
    chats: [],
    search: null,
    now: NOW,
    initialWorkId: null,
    inboxContext: {
      client,
      hqPath: null,
      chatOf: () => null,
      colorOf: () => null,
      openChat: () => {},
      openLink: () => {},
      openReport: () => {},
      onChanged: onRefresh,
      settling
    },
    onOpen: () => {},
    onRefresh,
    onBoard: () => {},
    onSearch: () => {}
  })
let tree: ReactTestRenderer
const show = (data: HqFeedResult | null, focusCard?: string) =>
  act(async () => {
    const next = screen(data, focusCard)
    if (tree) {
      tree.update(next)
    } else {
      tree = create(next)
    }
  })
const words = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(words).join(' ')
const at = (testID: string) =>
  tree.root.find((node) => String(node.type) === 'View' && node.props.testID === testID)
const overview = () => at('mobile-hq-overview')
const page = () => at('mobile-hq-work')
const pressables = (where: ReactTestInstance, match: (props: Record<string, unknown>) => boolean) =>
  where.findAll((node) => String(node.type) === 'Pressable' && match(node.props))
const buttons = (where: ReactTestInstance, label: string) => [
  ...pressables(where, (props) => props.accessibilityLabel === label),
  ...where.findAll(
    (node) => node.type === 'button' && (node.props['aria-label'] ?? words(node).trim()) === label
  )
]
/** Every press lands before the screen is drawn again, as two quick taps do. */
const press = (where: ReactTestInstance, label: string, times = 1) =>
  act(async () => {
    const found = buttons(where, label)
    expect(found, label).toHaveLength(1)
    for (let n = 0; n < times; n++) {
      const { disabled, onPress, onClick } = found[0].props
      expect(disabled, label).not.toBe(true)
      ;(onPress ?? onClick)()
    }
  })
const openAsk = () =>
  act(async () => {
    const asks = overview().find((node) => node.props['aria-labelledby'] === 'hq-overview-asks')
    const [ask] = asks.findAll((node) => node.type === 'button')
    ask.props.onClick({ currentTarget: null })
  })
const answerField = () =>
  page().find(
    (node) =>
      String(node.type) === 'TextInput' && node.props.accessibilityLabel === 'Answer this chat'
  )
const SENDS = 'Confirm: Approve'

beforeEach(() => {
  link = 'connected'
  calls.length = 0
  onRefresh.mockClear()
  settling = new HqpCardSettling()
  answer = ({ params }) =>
    params.kind === 'preview' ? preview(String(params.draftId)) : { kind: 'saved' }
  tree = undefined as unknown as ReactTestRenderer
})

it('the HQ view shows an approval and decides it without leaving the view', async () => {
  const held = approval('d1', 'Reply to Ann')
  const loose = approval('d2', 'Post to the store channel')
  const own = [
    work({ decisions: [{ id: 'e-d1', title: 'Reply to Ann', source: 'approve', live: true }] })
  ]
  const open = () => feed({ entries: [held.entry], inbox: [held.bell, loose.bell] }, own)
  await show(open())
  // The approval of a work waits on its page; the one no work holds is in the overview.
  expect(buttons(overview(), 'Approve')).toHaveLength(1)
  expect(words(overview())).toContain('Post to the store channel')
  await openAsk()
  expect(buttons(page(), 'Approve')).toHaveLength(1)
  expect(words(page())).toContain('Reply to Ann')
  expect(words(page())).not.toContain('Post to the store channel')

  const replies: ((value: unknown) => void)[] = []
  answer = ({ params }) =>
    params.kind === 'preview'
      ? preview(String(params.draftId))
      : new Promise((resolve) => replies.push(resolve))
  const approve = async () => {
    await press(page(), 'Approve')
    await press(page(), SENDS, 2)
  }
  await approve()
  expect(decisions()).toEqual([
    {
      kind: 'decide',
      draftId: 'd1',
      token: TOKEN,
      expires: NOW,
      reply: { action: 'approve' }
    }
  ])
  // It left before the Mac answered, from the page and from «Needs a decision».
  expect(words(page())).not.toContain('Reply to Ann')
  expect(words(overview())).not.toContain('Reply to Ann')

  // The pass wore out: the same card is sent once more under a new one, and no third time.
  await act(async () => replies[0]({ kind: 'changed' }))
  expect(decisions()).toHaveLength(2)
  expect(words(page())).not.toContain('Reply to Ann')
  await act(async () => replies[1]({ kind: 'changed' }))
  expect(decisions()).toHaveLength(2)
  expect(words(page())).toContain('The card changed.')
  expect(buttons(page(), 'Approve')).toHaveLength(1)

  await approve()
  expect(decisions()).toHaveLength(3)
  await act(async () => replies[2]({ kind: 'saved' }))
  expect(onRefresh).toHaveBeenCalled()
  // A read that started before the decision still lists it.
  await show(open())
  expect(buttons(page(), 'Approve')).toHaveLength(0)
  expect(words(page())).not.toContain('Reply to Ann')
  expect(buttons(overview(), 'Approve')).toHaveLength(1)
})

it('an answer typed on the HQ view goes to the asking chat', async () => {
  const question = entry({
    id: 'e-q',
    kind: 'chat.report',
    needs: 'owner:decision',
    address: 'store/till',
    sessionId: 'chat-a',
    title: 'Which till first?',
    body: 'Which till first?'
  })
  const own = [
    work({ decisions: [{ id: 'e-q', title: 'Which till first?', source: 'chat', live: true }] })
  ]
  const asked = () => feed({ entries: [question] }, own)
  await show(asked())
  await openAsk()
  await act(async () => answerField().props.onChangeText('The left one'))
  await show(asked())
  expect(answerField().props.value).toBe('The left one')
  // A failed read takes the whole view away for a while.
  await show(null)
  await show(asked())
  expect(answerField().props.value).toBe('The left one')

  answer = () => ({})
  await press(page(), 'Send', 2)
  expect(calls.filter((call) => call.method === 'chat.send').map((call) => call.params)).toEqual([
    { address: 'store/till', text: 'The left one', replyTo: 'e-q' }
  ])
  expect(words(page())).not.toContain('Which till first?')
})

it('a phone without the grant sees why it cannot approve on the HQ view', async () => {
  answer = () => ({ kind: 'denied' })
  await show(
    feed({
      inbox: [approval('d1', 'Reply to Ann').bell, approval('d2', 'Post to the store channel').bell]
    })
  )
  // Once over the list, not on each card.
  expect(words(overview()).match(/allow Board approvals for this phone/g)).toHaveLength(1)
  expect(buttons(overview(), 'Approve').map((button) => button.props.disabled)).toEqual([
    true,
    true
  ])
})

it('a decision with no work of its own takes its page along; a stale read does not', async () => {
  const held = approval('d1', 'Reply to Ann')
  const own = [
    work({
      workId: 'decision:e-d1',
      lead: null,
      members: [],
      decisions: [{ id: 'e-d1', title: 'Reply to Ann', source: 'approve', live: true }]
    })
  ]
  await show(feed({ entries: [held.entry], inbox: [held.bell] }, own))
  await openAsk()
  await press(page(), 'Approve')
  await press(page(), SENDS)
  await show(null)
  await show(feed({ entries: [held.entry], inbox: [held.bell] }, own))
  expect(words(page())).toContain('Till check')
  await show(feed({}, []))
  expect(tree.root.findAll((node) => node.props.testID === 'mobile-hq-work')).toHaveLength(0)
})

it('a card picked in the drawer opens its work, or the overview when no work holds it', async () => {
  const held = approval('d1', 'Reply to Ann')
  const loose = Array.from({ length: 5 }, (_, n) =>
    bell({ id: `r${n}`, kind: 'hq-report', title: `Report ${n}`, body: `Report ${n}` })
  )
  const own = [
    work({ decisions: [{ id: 'e-d1', title: 'Reply to Ann', source: 'approve', live: true }] })
  ]
  const open = feed({ entries: [held.entry], inbox: [held.bell, ...loose] }, own)
  await show(null, 'e-d1')
  await show(open)
  expect(buttons(page(), 'Approve')).toHaveLength(1)
  expect(words(overview()).match(/Report \d/g)).toHaveLength(3)
  await show(open, 'inbox:r0')
  expect(tree.root.findAll((node) => node.props.testID === 'mobile-hq-work')).toHaveLength(0)
  expect(words(overview()).match(/Report \d/g)).toHaveLength(5)
})

/** Presses a tab or a status filter of the overview; its words come first, then the count. */
const pick = (name: string) =>
  act(async () => {
    const [button] = overview().findAll(
      (node) => node.type === 'button' && words(node).trim().startsWith(name)
    )
    button.props.onClick({ currentTarget: null })
  })
const picked = (name: string) =>
  overview().findAll(
    (node) =>
      node.type === 'button' &&
      node.props['aria-pressed'] === true &&
      words(node).trim().startsWith(name)
  ).length

it('a request no work holds is in Overview and Decisions, and a review being read stays open', async () => {
  const loose = approval('d2', 'Post to the store channel')
  await show(feed({ inbox: [loose.bell] }, [work({ review: true, lead: null })]))
  await press(overview(), 'Approve')
  for (const section of ['Overview', 'Decisions', 'Overview']) {
    await pick(section)
    for (const filter of ['All', 'Needs you', 'All']) {
      await pick(filter)
      expect(words(overview()), `${section}, ${filter}`).toContain('Post to the store channel')
      expect(buttons(overview(), SENDS), `${section}, ${filter}`).toHaveLength(1)
    }
  }
  expect(decisions()).toHaveLength(0)
})

it('the section and the search picked while the works load stay when they come', async () => {
  await show(null)
  const field = overview().findByType('input' as never)
  await pick('Goals')
  await show(feed())
  expect(picked('Goals')).toBe(1)
  expect(overview().findByType('input' as never)).toBe(field)
  await show(null)
  expect(words(overview())).toContain('Loading work…')
  await show(feed())
  expect(picked('Goals')).toBe(1)
})

it('a decision is said once: by its card, or by a line when no card is open for it', async () => {
  const held = approval('d1', 'Reply to Ann')
  const own = [
    work({
      goal: 'Ship on Friday',
      decisions: [
        { id: 'e-d1', title: 'Reply to Ann', source: 'approve', live: true },
        { id: 'plan-1', title: 'Keep the date?', source: 'Plan' }
      ]
    })
  ]
  await show(feed({ entries: [held.entry], inbox: [held.bell] }, own))
  await openAsk()
  expect(words(page()).match(/Reply to Ann/g)).toHaveLength(1)
  expect(words(page()).match(/Keep the date\?/g)).toHaveLength(1)
  // Only the Mac's checkpoint says whose goal it is, so the page is drawn from it.
  expect(words(page())).toMatch(/Goal\s+·\s+Plan\s+Ship on Friday/)
  await show(feed({}, own))
  expect(words(page()).match(/Reply to Ann/g)).toHaveLength(1)
})

it('a decision pressed without a link sends nothing and keeps the card with the reason', async () => {
  const loose = approval('d2', 'Post to the store channel')
  await show(feed({ inbox: [loose.bell] }, []))
  await press(overview(), 'Approve')
  link = 'reconnecting'
  await press(overview(), SENDS, 2)
  expect(decisions()).toHaveLength(0)
  expect(words(overview())).toContain('Post to the store channel')
  expect(words(overview())).toContain('Not sent: no connection to your Mac.')
  link = 'connected'
  await press(overview(), 'Approve')
  await press(overview(), SENDS, 2)
  expect(decisions()).toHaveLength(1)
})

it('a card opened again after it was done shows at once', () => {
  const card = (createdAt: number) =>
    ({ id: 'n1', type: 'fyi', inbox: { id: 'n1', createdAt } }) as unknown as HqPlusCard
  const hold = settling.of(card(NOW), client)
  hold.begin()
  hold.end(null)
  expect(settling.hidden(card(NOW))).toBe(true)
  expect(settling.hidden(card(NOW + 1))).toBe(false)
})
