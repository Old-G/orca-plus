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
const settleAgentDraft = vi.fn(async () => {})
const markDone = vi.fn(async () => {})
let feed: {
  entries: unknown[]
  inbox: unknown[]
  sessions: unknown[]
  now: number
  ledger: unknown
}
let markdown = ''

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
  mocks.start.mockResolvedValue({ ok: true, delivered: Promise.resolve(true) })
  feed = {
    entries: [],
    inbox: [],
    sessions: [],
    now: Date.now(),
    ledger: { conversations: [], waitingPlaces: {} }
  }
  markdown = '# Updates\n\n## Decide\n\n| 1 | Update Acme | yes |\n| 2 | Update Beta | yes |\n'
  vi.stubGlobal('api', {
    ...window.api,
    runtime: { call: vi.fn(async () => ({ ok: true, result: feed })) },
    hqProjects: { wikiPage: async () => ({ ok: true, markdown }) },
    outgoingApproval: { settleAgentDraft },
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
  expect(settleAgentDraft).toHaveBeenCalledExactlyOnceWith('draft-1', 'approved')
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

it('accepts the numbers the phone showed, and nothing once the report is written again', async () => {
  feed.inbox = [bell('r1', REPORT)]
  const accept = { act: 'accept', proposals: [1, 2] } as const
  expect(await press('inbox:r1', { ...accept, proposals: [...accept.proposals] })).toBeNull()
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(
    'wt-hq',
    expect.objectContaining({ path: REPORT }),
    '1 да, 2 да'
  )
  expect(markDone).toHaveBeenCalledWith('r1', 'accept', REPORT)
  markdown += '| 3 | Update Gamma | yes |\n'
  expect(await press('inbox:r1', { act: 'accept', proposals: [1, 2] })).toMatch(/changed/)
  expect(await press('inbox:r1', { act: 'fix-now' })).toMatch(/changed/)
  expect(mocks.start).toHaveBeenCalledTimes(1)
  expect(mocks.fix).not.toHaveBeenCalled()
})

it('Fix now runs on a Codex report only and says what is left', async () => {
  feed.inbox = [bell('r2', CODEX)]
  mocks.fix.mockResolvedValueOnce({ ok: false, message: '1 opened, 1 waits' })
  expect(await press('inbox:r2', { act: 'fix-now' })).toBe('1 opened, 1 waits')
  expect(await press('inbox:r2', { act: 'accept', proposals: [1] })).toMatch(/changed/)
  expect(mocks.start).not.toHaveBeenCalled()
})

it('an incoming request held for review stays on the Mac', async () => {
  feed.inbox = [bell('r3', REPORT, { actions: [{ id: 'hq-incoming-review', label: 'Review' }] })]
  expect(await press('inbox:r3', { act: 'to-chat' })).toMatch(/on your Mac/)
  expect(mocks.open).not.toHaveBeenCalled()
})
