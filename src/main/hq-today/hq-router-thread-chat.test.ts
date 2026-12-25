import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { pulseChats } from '../orca-plus/pulse/pulse-chat-links'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { freshAnchorHint, recordAnchorHint } from '../orca-plus/pulse/pulse-router-anchor-hint'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import * as slackBot from '../slack/slack-identity'
import * as slackReader from '../slack/slack-reader-token-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqRouterAdmission } from './hq-router-guard'
import { bindHqRouterMode } from './hq-router-mode'
import { hqTriageCandidate } from './hq-router-triage'
import * as spaces from './hq-spaces'
import { hqRouterIntakeDeps } from './register-hq-router'

const now = Date.now()
const ts = (ago: number): string => ((now - ago) / 1000).toFixed(6)
const root = ts(60_000)
const card: HqIntake = {
  channel: 'D100',
  ts: ts(1_000),
  threadTs: root,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'Please add the second column too',
  links: [],
  files: [],
  permalink: null,
  at: now - 1_000,
  project: null,
  repoId: null,
  summary: ''
}
const space = {
  slug: 'work',
  name: 'Acme',
  color: '#aaa',
  messenger: 'slack',
  projects: ['support'],
  repoIds: ['repo']
}
const other = { ...space, slug: 'private', messenger: 'other', projects: ['p'], repoIds: ['off'] }

let c: PulseCore
let hqPath: string
beforeEach(() => {
  c = new PulseCore(':memory:')
  hqPath = mkdtempSync(join(tmpdir(), 'router-thread-chat-'))
  mkdirSync(join(hqPath, 'projects'))
  vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true)
  vi.spyOn(slackReader, 'getSlackReaderMetadata').mockReturnValue({
    teamId: 'T1',
    user: { id: 'owner' }
  } as never)
  vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null)
  vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue({
    spaces: [space, other],
    groupRooms: new Map(),
    projectOfRepo: new Map([['repo', 'support']]),
    defaultRoom: null,
    complete: true
  } as never)
})
afterEach(() => {
  bindHqRouterMode(null)
  vi.restoreAllMocks()
  c.close()
  rmSync(hqPath, { recursive: true, force: true })
})

function wire(workspace: string, project: string) {
  c.db
    .prepare(
      `INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at)
       VALUES ('writer','acme/writer',?,?,'working',1,?)`
    )
    .run(workspace, project, now)
  c.db
    .prepare(
      `INSERT INTO chat_events(at,kind,session_id,channel,ts,thread_ts,source,dedupe) VALUES (?,'send','writer','D100',?,?,'test','send:1')`
    )
    .run(now - 30_000, ts(30_000), root)
  const settings = { hqPath, hqFeedMode: 'mechanical', hqRouterSendFirst: true }
  const router = pulseRouter(() => c)
  const chats = pulseChats(() => c)
  const runtime = {
    pulseGetSession: (id: string) => getSession(c, id),
    pulseLiveSessionOf: (id: string) => id,
    pulseRouter: () => router,
    pulseChats: () => chats,
    pulseIntake: () => intake(() => c),
    pulseRouterAnchor: () => ({
      hint: (lookup: never, at: number) => recordAnchorHint(c, lookup, at),
      fresh: (lookup: never, at: number) => freshAnchorHint(c, lookup, at)
    }),
    openedAgentSessionRecordStore: () => null
  } as unknown as OrcaRuntimeService
  const store = { getSettings: () => settings, updateSettings() {} } as never
  const deps = hqRouterIntakeDeps(store, runtime, {} as never)
  const admit = (routed: HqIntake, check: 'manual' | 'send') =>
    hqRouterAdmission(runtime, () => hqPath, routed, check, 'writer')
  return { route: deps.route!, routeAllowed: deps.routeAllowed!, admit }
}

const review = { target: 'new', how: 'none', manual: true, askFirst: true }

const inMode = (mode: 'auto' | 'manual') =>
  bindHqRouterMode(() => ({ hqRouterMode: mode, hqRouterModeAt: 0 }))

it('in Manual offers the chat that wrote last in the thread, for the owner to send', async () => {
  inMode('manual')
  const { route, routeAllowed, admit } = wire('_all', 'HQ')
  const offered = (await route(card, { mark: true }))!
  expect(offered).toMatchObject({ target: 'writer', manual: true, askFirst: true, auto: false })
  expect(offered.sendFirst).toBeFalsy()
  const routed = { ...card, route: offered }
  expect(hqTriageCandidate(routed)).toBe(false)
  expect(await routeAllowed(routed)).toBe(true)
  expect(await admit(routed, 'send')).toBeNull()
  expect(await admit(routed, 'manual')).not.toBeNull()
  c.db.exec("UPDATE sessions SET state='closed', closed_at=2 WHERE session_id='writer'")
  expect(await admit(routed, 'manual')).toBeNull()
})

it('in Auto leaves a card an HQ chat takes by itself as it was', async () => {
  inMode('auto')
  const { route } = wire('_all', 'HQ')
  const kept = (await route(card, { mark: true }))!
  expect(kept).toMatchObject(review)
  expect(hqTriageCandidate({ ...card, route: kept })).toBe(true)
})

it('in Auto offers the chat on a card that waits for the owner anyway', async () => {
  inMode('auto')
  const { route } = wire('_all', 'HQ')
  const waiting = { ...card, pasted: true } as never
  const offered = (await route(waiting, { mark: true }))!
  expect(offered).toMatchObject({ target: 'writer', manual: true, askFirst: true, auto: false })
  expect(offered.sendFirst).toBeFalsy()
})

it('never names a chat of another room', async () => {
  inMode('manual')
  const { route } = wire('private', 'p')
  const kept = (await route(card, { mark: true }))!
  expect(kept).toMatchObject(review)
  expect(JSON.stringify(kept)).not.toContain('writer')
})

it('does not offer the chat again after it said the message is not its work', async () => {
  inMode('manual')
  const { route } = wire('_all', 'HQ')
  const refused = { ...card, notMine: [{ chat: 'writer', why: 'no', at: now }] } as never
  expect(await route(refused, { mark: true })).toMatchObject(review)
})

it('keeps a rule that sends the place to a new HQ chat above the thread', async () => {
  inMode('manual')
  c.db.prepare("INSERT INTO ledger_rules(place,project,at) VALUES ('dm:U100','HQ',1)").run()
  const { route } = wire('_all', 'HQ')
  expect(await route(card, { mark: true })).toMatchObject({ target: 'new', hqTarget: true })
})

it.each([
  ['after the writer', 10_000, 'new'],
  ['before the writer', 50_000, 'writer']
])('a chat the owner chose %s decides whether the writer is offered', async (_, ago, target) => {
  inMode('manual')
  const { route, admit } = wire('_all', 'HQ')
  c.db.exec(
    `INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at)
     VALUES ('chosen','acme/chosen','_all','HQ','working',1,${now})`
  )
  c.db
    .prepare(
      `INSERT INTO router_bindings(channel,ts,thread_ts,task,chat,source,at)
       VALUES ('D100',?,?,'chosen','chosen','choice',?)`
    )
    .run(`choice:${root}`, root, now - ago)
  const shown = (await route(card, { mark: true }))!
  expect(shown.target).toBe(target)
  expect(!!(await admit({ ...card, route: shown }, 'manual'))).toBe(target === 'writer')
})
