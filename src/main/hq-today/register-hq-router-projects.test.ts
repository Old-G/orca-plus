import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import * as slackBot from '../slack/slack-identity'
import * as slackReader from '../slack/slack-reader-token-store'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import * as spaces from './hq-spaces'
import { hqRouterIntakeDeps } from './register-hq-router'

const card: HqIntakeDraft = {
  channel: 'D100',
  ts: '1800000000.123456',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'Is DEV-777 ready?',
  links: [],
  files: [],
  permalink: null,
  at: Date.now()
}
let core: PulseCore
let folder: string
let hint: unknown = null
const fetched = vi.fn()

beforeEach(() => {
  core = new PulseCore(':memory:')
  hint = null
  folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  mkdirSync(join(folder, 'projects'))
  mkdirSync(join(folder, 'runs'))
  for (const [slug, id] of [
    ['support', 'repo'],
    ['integration', 'api'],
    ['outside', 'off']
  ]) {
    writeFileSync(
      join(folder, 'projects', `${slug}.md`),
      `---\nid: ${id}\nproject: ${slug}\nstatus: active\n---\n# ${slug}\n`
    )
  }
  vi.stubEnv('OPENROUTER_API_KEY', 'test-key')
  fetched.mockReset().mockImplementation(async (_url: string, init: { body: string }) => {
    const { criteria } = JSON.parse(init.body).questions.project
    const at = Object.keys(criteria).find((key) => criteria[key].startsWith('integration'))
    return Response.json({ answers: { project: { choice: at, probabilities: { [at!]: 0.8 } } } })
  })
  vi.stubGlobal('fetch', fetched)
  vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true)
  vi.spyOn(slackReader, 'getSlackReaderMetadata').mockReturnValue({
    teamId: 'T1',
    user: { id: 'owner' }
  } as never)
  vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null)
  const space = { slug: 'work', name: 'Acme', color: '#aaa', messenger: 'slack' }
  vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue({
    spaces: [
      { ...space, projects: ['support', 'integration'], repoIds: ['repo', 'api'] },
      { ...space, slug: 'personal', messenger: 'other', projects: ['outside'], repoIds: ['off'] }
    ],
    groupRooms: new Map(),
    projectOfRepo: new Map([
      ['repo', 'support'],
      ['api', 'integration']
    ]),
    defaultRoom: null,
    complete: true
  } as never)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  core.close()
  rmSync(folder, { recursive: true, force: true })
})

function route(draft: HqIntakeDraft) {
  const router = pulseRouter(() => core)
  const runtime = {
    pulseGetSession: (id: string) => getSession(core, id),
    pulseRouter: () => router,
    pulseIntake: () => intake(() => core),
    pulseChats: () => ({ taskLocks: () => [] }),
    pulseLiveSessionOf: (id: string) => id,
    pulseRouterAnchor: () => ({ hint: () => hint }),
    parts: { host: { openedAgentSessionRecordStore: () => null } }
  } as unknown as OrcaRuntimeService
  const store = { getSettings: () => ({ hqPath: folder }), updateSettings() {} } as never
  return hqRouterIntakeDeps(store, runtime, {} as never).route!(draft, { mark: true })
}
const offered = () =>
  core.db
    .prepare('SELECT offered FROM router_projects')
    .all()
    .map((row) => String(row.offered))

it('asks only for the project when a task number settled the chat, among the room’s own projects', async () => {
  const found = await route(card)
  expect(found).toMatchObject({
    target: 'new',
    projects: [{ slug: 'integration', repoId: 'api', share: 0.8 }]
  })
  expect(fetched).toHaveBeenCalledTimes(1)
  const { questions } = JSON.parse(fetched.mock.calls[0][1].body)
  expect(Object.keys(questions)).toEqual(['project'])
  expect(JSON.stringify(questions)).not.toContain('outside')
  expect(offered()).toEqual(['[{"slug":"integration","share":0.8}]'])
})

it('a review made before the chats still offers: both named projects, or the model’s for a foreign anchor', async () => {
  hint = {
    ok: true,
    target: 'foreign',
    chain: [],
    why: 'secret chat',
    anchor: { via: 'thread', channel: 'D100', ts: '1.1' }
  }
  const foreign = await route({ ...card, text: 'Please connect it' })
  expect(foreign).toMatchObject({ manual: true, projects: [{ slug: 'integration' }] })
  expect(JSON.stringify(foreign)).not.toContain('secret')
  expect(fetched).toHaveBeenCalledTimes(1)

  hint = null
  core.db
    .prepare('INSERT INTO ledger_rules(place,project,at) VALUES (?,?,1)')
    .run('dm:U100', 'support')
  const both = await route({ ...card, text: 'Please check the integration page' })
  expect(both?.projects?.map((project) => project.slug)).toEqual(['support', 'integration'])
  expect(fetched).toHaveBeenCalledTimes(1)
})

it('a project journal that cannot be written costs neither the route nor its projects', async () => {
  core.db.exec('DROP TABLE router_projects')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await route(card)).toMatchObject({ projects: [{ slug: 'integration' }] })
  expect(warn).toHaveBeenCalled()
})
