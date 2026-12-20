import { afterEach, expect, it, vi } from 'vitest'
import { slackRequestBellItem } from '../../shared/hq-slack-request-bell'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import { bindIncomingHold } from './hq-incoming-hold'
import { bindScoutReader, refreshIncomingSlack } from './hq-incoming-slack-refresh'
import { incomingInput } from './hq-incoming-input'
import { prepareIncoming } from './hq-incoming-memory'
import { verifyIncomingSource } from './hq-incoming-source'

const data = vi.hoisted(() => ({
  account: { teamId: 'T000001', user: { id: 'U000001' } },
  team: 'T000001',
  room: 'team',
  active: 'team',
  row: {} as Record<string, unknown>,
  calls: [] as string[]
}))

vi.mock('../slack/slack-reader-token-store', () => ({
  getSlackReaderMetadata: () => data.account,
  hasSlackReaderToken: () => true
}))
vi.mock('../slack/slack-reader', () => ({
  withSlackReader: (run: (token: string, owner: string) => unknown) =>
    run('fixture', data.account.user.id)
}))
vi.mock('../slack/slack-request', () => ({
  asSlackRecord: (row: unknown) => row ?? {},
  slackRequest: async (_token: string, method: string) => {
    data.calls.push(method)
    if (method === 'auth.test') {
      return {
        team_id: data.team,
        user_id: data.account.user.id,
        url: 'https://example.slack.com/'
      }
    }
    if (method === 'users.info') {
      return { user: { id: 'U000002', is_bot: false, name: 'Reviewer' } }
    }
    if (method === 'conversations.history') {
      return { messages: [data.row] }
    }
    throw new Error('unapproved synthetic operation')
  }
}))
vi.mock('./hq-router-source', () => ({
  readHqRouterScope: async () => {
    const room = data.room
    return {
      key: room,
      room,
      projects: ['example'],
      repos: ['repo'],
      projectOfRepo: new Map([['repo', 'example']]),
      placeProject: 'example',
      watchedLead: null,
      dmHistory: false,
      currentSource: () => data.room === room
    }
  }
}))

let db: PulseDb
const ts = '1800000001.000000'
const link = 'https://example.slack.com/archives/D000001/p1800000001000000'
const full = 'Full request.\nPreserve the line break.'
function fixture(id = `D000001:${ts}`) {
  db = new PulseDb(':memory:')
  data.row = { type: 'message', user: 'U000002', text: full, ts }
  bindIncomingHold({ active: () => true, held: db.intake.reviews.held })
  const runtime = {
    pulseIntake: () => db.intake,
    pulseRouter: () => db.router,
    pulseHeadquarters: (room: string) => db.works.headquarters(room),
    pulseAttribution: () => {
      throw new Error('Ledger disabled')
    }
  } as unknown as OrcaRuntimeService
  const store = {
    getSettings: () => ({ hqPath: '/test', hqActiveSpace: data.active, hqLedger: 'off' }),
    getRepo: () => ({ id: 'repo', path: '/test', kind: 'git' })
  } as unknown as Store
  const card = slackRequestBellItem(
    {
      id,
      title: 'Display only',
      author: 'Do not trust this author',
      permalink: link,
      channelName: 'dm',
      quote: 'Short',
      description: '',
      foundAt: new Date(1800000001000).toISOString()
    },
    null
  )
  bindScoutReader(runtime, [card])
  const item = db.addInboxItem(card).record
  const read = () => refreshIncomingSlack(runtime, incomingInput(runtime, item.id)!)
  const prepare = () =>
    prepareIncoming(
      { store, runtime },
      item.id,
      () => ({ summary: 'Summary', reasons: [], next: '' }),
      (input) => refreshIncomingSlack(runtime, input)
    )
  return { read, prepare, item }
}
afterEach(() => {
  bindIncomingHold(undefined)
  data.calls.length = 0
  data.room = data.active = 'team'
  data.team = data.account.teamId = 'T000001'
  db?.close()
})

it('obtains a scout source without the ledger and revokes it on room or account change', async () => {
  const { prepare, item } = fixture()
  expect(data.calls).toHaveLength(0)
  const found = await prepare()
  expect(found?.review).toMatchObject({
    original: full,
    author: 'Reviewer',
    source: 'slack',
    blockers: []
  })
  if (!found) {
    throw new Error('missing verified source')
  }
  const { input } = found
  const proof = await verifyIncomingSource({
    provider: input.source,
    intake: input.intake,
    waiting: null,
    link,
    author: input.author,
    original: input.original,
    ...input.origin
  })
  expect(proof.ok).toBe(true)
  expect(found.current()).toBe(true)
  data.active = 'other-room'
  expect(found.current()).toBe(false)
  expect(await prepare()).toBeNull()
  data.active = 'team'
  data.account.teamId = 'T000002'
  expect(found.current()).toBe(false)
  expect((await prepare())?.review.targets).toEqual([])
  expect(db.listInbox()[0].id).toBe(item.id)
})

it.each([
  { user: 'U000003' },
  { bot_id: 'B000001' },
  { hidden: true },
  { files: [{}] },
  { channel: 'D000002' },
  { ts: '1800000002.000000' },
  { thread_ts: '1799999999.000000' }
])('refuses a mismatched or incomplete source %o', async (patch) => {
  const { read } = fixture()
  data.row = { ...data.row, ...patch }
  expect((await read())?.scout).toBeUndefined()
})

it('refuses the wrong connected workspace before fetching a scout message', async () => {
  const { read } = fixture()
  data.team = 'T000002'
  expect((await read())?.scout).toBeUndefined()
  expect(data.calls).toEqual(['auth.test'])
})

it('does not use a message belonging to another scout row', async () => {
  const { read } = fixture('D000002:1800000001.000000')
  expect((await read())?.scout).toBeUndefined()
  expect(data.calls).toHaveLength(0)
})
