// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { HqDesktopCardAct } from '../../../../../shared/rpc-contract/hq-projects-params'

const mocks = vi.hoisted(() => ({
  start: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  open: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true })),
  fix: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true }))
}))
vi.mock('../hq/hq-ask-chat', async (original) => ({
  ...(await original<object>()),
  startHqChatWithPrompt: mocks.start,
  startHqReportDecisions: mocks.start
}))
vi.mock('./hq-plus-card-chat', () => ({ openHqPlusCardChat: mocks.open }))
vi.mock('./hq-plus-codex-fix', () => ({ runHqPlusCodexFix: mocks.fix }))
vi.mock('../hq/hq-today-actions', async (original) => ({
  ...(await original<object>()),
  findHqWorktreeId: () => 'wt-hq'
}))

import { answerHqCardOnce } from './hq-card-settling'
import { runPhoneCardPress } from './hq-plus-phone-press'

const REPORT = 'updates/upstream-1.md'
const CODEX = 'updates/codex-review-1.md'
const settlePhoneSend = vi.fn(async () => {})
const phoneSendHolds = vi.fn<() => Promise<boolean>>()
const markDone = vi.fn(async () => {})
let feed: {
  entries: unknown[]
  inbox: unknown[]
  sessions: unknown[]
  now: number
  ledger: unknown
}
const readFeed = vi.fn<() => Promise<unknown>>()

const conversation = (key: string) => ({
  id: `c-${key}`,
  key,
  project: 'app',
  projectHow: 'rule',
  title: 'Review requested: Speed up the import',
  state: 'you',
  lastAt: Date.now(),
  sessionId: null,
  messages: [{ direction: 'in', author: 'Ann', text: 'Look?', link: null, at: Date.now() }]
})
const bell = (id: string, refId: string, over: object = {}) => ({
  id,
  kind: 'hq-report',
  title: 'Report ready',
  body: null,
  urgency: 'normal',
  refKind: 'report',
  refId,
  actions: [{ id: 'report-open', label: 'Open' }],
  dedupeKey: null,
  createdAt: Date.now(),
  readAt: null,
  doneAt: null,
  doneAction: null,
  ...over
})
const draft = {
  id: 'j-draft',
  at: Date.now(),
  workspace: 'acme',
  kind: 'approve.request',
  project: 'app',
  address: null,
  sessionId: null,
  personId: null,
  title: 'Approve: message → #acme',
  body: 'Hello',
  needs: 'owner:approve',
  status: 'open',
  replyTo: null,
  refKind: 'draft',
  refId: 'draft-1',
  links: [],
  source: 'approve-gate',
  dedupeKey: 'approve.request:draft-1'
}
const press = (card: string, act: HqDesktopCardAct) =>
  runPhoneCardPress({ kind: 'card', card, ...act })
const send = { act: 'send', draftId: 'draft-1', title: 'message → #acme', body: 'Hello' } as const

beforeEach(() => {
  vi.clearAllMocks()
  phoneSendHolds.mockReset().mockResolvedValue(true)
  mocks.start.mockResolvedValue({ ok: true, delivered: Promise.resolve(true) })
  feed = {
    entries: [],
    inbox: [],
    sessions: [],
    now: Date.now(),
    ledger: { conversations: [], waitingPlaces: {} }
  }
  readFeed.mockReset().mockImplementation(async () => ({ ok: true, result: feed }))
  vi.stubGlobal('api', {
    ...window.api,
    runtime: { call: readFeed },
    outgoingApproval: { settlePhoneSend, phoneSendHolds },
    pulseBell: { markDone, list: async () => [] }
  })
})

it('finds the card of an MR or a letter that has no bell item and no journal entry', async () => {
  const MR = 'gitlab:acme/app!7'
  const MAIL = 'gmail:t1'
  feed.ledger = { conversations: [conversation(MR), conversation(MAIL)], waitingPlaces: {} }
  for (const key of [MR, MAIL]) {
    expect(await press(`conv:${key}`, { act: 'to-chat' })).toBeNull()
    expect(mocks.open).toHaveBeenLastCalledWith(expect.objectContaining({ key: `conv:${key}` }))
  }
  expect(await press('conv:gitlab:acme/app!8', { act: 'to-chat' })).toMatch(/already closed/)
  expect(mocks.open).toHaveBeenCalledTimes(2)
})

it('sends the text main checked, for that draft only', async () => {
  feed.entries = [draft]
  expect(await press('j-draft', { ...send, draftId: 'draft-2' })).toMatch(/Nothing was done/)
  expect(mocks.start).not.toHaveBeenCalled()
  expect(await press('j-draft', send)).toBeNull()
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
    'wt-hq',
    expect.stringMatching(/Куда: #acme[\s\S]*Hello$/),
    expect.any(String)
  )
  expect(settlePhoneSend).toHaveBeenCalledExactlyOnceWith('draft-1')
})

it('sends nothing once the phone lost its permission while the card was read', async () => {
  feed.entries = [draft]
  phoneSendHolds.mockResolvedValue(false)
  expect(await press('j-draft', send)).toMatch(/Nothing was done/)
  expect(readFeed).toHaveBeenCalledTimes(2)
  expect(mocks.start).not.toHaveBeenCalled()
  expect(settlePhoneSend).not.toHaveBeenCalled()
})

it('a card the Mac is answering takes no press', async () => {
  feed.entries = [draft]
  let finish = (): void => {}
  const onMac = answerHqCardOnce(
    'j-draft',
    () => new Promise((resolve) => (finish = () => resolve({ ok: true })))
  )
  expect(await press('j-draft', send)).toMatch(/already being answered/)
  expect(mocks.start).not.toHaveBeenCalled()
  finish()
  await onMac
})

it('does nothing on a card the Mac answered between the first read and the lock', async () => {
  feed.entries = [draft]
  const open = { ok: true, result: feed }
  const answered = { ok: true, result: { ...feed, entries: [{ ...draft, status: 'done' }] } }
  const onMac = vi.fn(async () => ({ ok: true }) as const)
  readFeed.mockResolvedValueOnce(open).mockImplementationOnce(async () => {
    expect(await answerHqCardOnce('j-draft', onMac)).toMatchObject({ ok: false })
    return answered
  })
  expect(await press('j-draft', send)).toMatch(/already closed/)
  expect(readFeed).toHaveBeenCalledTimes(2)
  expect(onMac).not.toHaveBeenCalled()
  expect(mocks.start).not.toHaveBeenCalled()
  expect(settlePhoneSend).not.toHaveBeenCalled()
})

it('Fix now runs on a Codex report only and says what is left', async () => {
  feed.inbox = [bell('r2', CODEX)]
  mocks.fix.mockResolvedValueOnce({ ok: false, message: '1 opened, 1 waits' })
  expect(await press('inbox:r2', { act: 'fix-now' })).toBe('1 opened, 1 waits')
  feed.inbox = [bell('r1', REPORT)]
  expect(await press('inbox:r1', { act: 'fix-now' })).toMatch(/changed/)
  expect(mocks.fix).toHaveBeenCalledTimes(1)
})

it('an incoming request held for review stays on the Mac', async () => {
  feed.inbox = [bell('r3', REPORT, { actions: [{ id: 'hq-incoming-review', label: 'Review' }] })]
  expect(await press('inbox:r3', { act: 'to-chat' })).toMatch(/on your Mac/)
  expect(mocks.open).not.toHaveBeenCalled()
})
