import { afterEach, expect, it, vi } from 'vitest'
import { slackRequestBellItem } from '../../shared/hq-slack-request-bell'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { bindIncomingHold, incomingKey } from './hq-incoming-hold'
import { incomingInput } from './hq-incoming-input'
import { prepareIncoming } from './hq-incoming-memory'
import { refreshPinnedSource } from './hq-incoming-source-refresh'

const data = vi.hoisted(() => ({
  viewer: { id: '100', username: 'Example' },
  connection: null as unknown,
  comments: [] as unknown[],
  calls: [] as string[]
}))

vi.mock('../clickup/clickup-credential-store', () => ({
  getStoredClickUpMetadata: () =>
    (data.connection ??= { viewer: data.viewer, selectedWorkspaceId: '20' }),
  hasStoredClickUpCredential: () => true,
  loadStoredClickUpToken: () => 'fixture',
  setClickUpCredentialError: () => {}
}))
vi.mock('../clickup/clickup-request', () => ({
  clickUpRequest: async (_access: string, path: string) => {
    data.calls.push(path)
    if (path === '/user') {
      return { user: data.viewer }
    }
    if (path === '/task/aa12?include_markdown_description=true') {
      return { id: 'aa12', name: 'Example', team_id: '20', date_updated: 1_800_000_001_000 }
    }
    if (path === '/task/aa12/comment') {
      return { comments: data.comments }
    }
    throw new Error('Unexpected address')
  },
  ClickUpApiError: Error,
  isClickUpAuthError: () => false
}))
vi.mock('./hq-router-source', () => ({
  readHqRouterScope: async () => ({
    key: 'team',
    room: 'team',
    projects: ['example'],
    repos: ['repo'],
    projectOfRepo: new Map([['repo', 'example']]),
    placeProject: 'example',
    watchedLead: null,
    dmHistory: false,
    currentSource: () => true
  })
}))

let db: PulseDb
const at = 1_800_000_001_000
const reviewer = { id: '200', username: 'Reviewer' }
const comment = (user: unknown, text = 'Full request.\nPreserve the line break.') => ({
  id: '3',
  user,
  date: at,
  comment_text: text
})
function fixture() {
  db = new PulseDb(':memory:')
  bindIncomingHold({ active: () => true, held: db.intake.reviews.held })
  const runtime = {
    pulseIntake: () => db.intake,
    pulseRouter: () => db.router,
    pulseHeadquarters: (room: string) => db.works.headquarters(room),
    pulseAttribution: () => {
      throw new Error('Ledger disabled')
    },
    pulseListWaitings: () => []
  } as unknown as OrcaRuntimeService
  const store = {
    getSettings: () => ({ hqPath: '/test', hqActiveSpace: 'team', hqLedger: 'off' }),
    getRepo: () => ({ id: 'repo', path: '/test', kind: 'git' })
  } as unknown as Store
  const card = slackRequestBellItem(
    {
      id: 'clickup:aa12:3',
      source: 'clickup',
      clickupTaskId: 'aa12',
      kind: 'answer',
      channelName: 'ClickUp · DEV-1',
      author: 'Do not trust this author',
      permalink: 'https://app.clickup.com/t/aa12',
      quote: 'Short',
      ask: 'Short',
      title: 'Example',
      description: '',
      project: null,
      foundAt: new Date(at).toISOString()
    },
    null
  )
  const item = db.addInboxItem(card).record
  const prepare = () =>
    prepareIncoming(
      { store, runtime },
      item.id,
      () => ({ summary: 'Summary', reasons: [], next: '' }),
      refreshPinnedSource
    )
  return { runtime, item, prepare }
}
afterEach(() => {
  bindIncomingHold(undefined)
  data.calls.length = 0
  db?.close()
})

it('reads a ClickUp scout comment through the authenticated reader and offers a destination', async () => {
  data.comments = [comment(reviewer)]
  const { prepare } = fixture()
  const found = await prepare()
  expect(found?.review).toMatchObject({
    original: 'Full request.\nPreserve the line break.',
    author: 'Reviewer',
    source: 'clickup',
    blockers: []
  })
  expect(found?.review.targets.some((t) => t.kind === 'new')).toBe(true)
  expect(found?.input.keys).toContain(incomingKey('clickup', 'comment:3'))
  expect(found?.current()).toBe(true)
})

it('keeps the card unconfirmed when the authenticated read finds another author or no comment', async () => {
  const { runtime, item, prepare } = fixture()
  data.comments = [comment(data.viewer)]
  expect((await prepare())?.review.targets ?? []).toEqual([])
  data.comments = []
  expect((await prepare())?.review.targets ?? []).toEqual([])
  expect(incomingInput(runtime, item.id)?.conflicts.length).toBeGreaterThan(0)
})
