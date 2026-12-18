import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { observeRouter, routingToken } from './hq-router-observe'
import { afterEach, expect, it, vi } from 'vitest'
import * as source from './hq-router-source'
import * as clickUp from '../clickup/clickup-credential-store'
import * as slackReader from '../slack/slack-reader-token-store'
import * as slackBot from '../slack/slack-identity'
import * as spaces from './hq-spaces'
import { clickUpCardAccount } from './hq-router-scope'
import { hqPlacementRevision, setHqSpaceLiveGroups } from './hq-spaces'
import type { HqProjectPage } from '../../shared/hq-project-pages'
import { hqIntakePrompt, type HqIntake } from '../../shared/hq-slack-intake'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { intake, watch } from '../orca-plus/pulse/pulse-intake'
import { syncWorks } from '../orca-plus/pulse/pulse-works'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hqUnassigned } from './hq-router-triage'
import { taskProjects } from './hq-router-work'
import { hqRouterChats } from './hq-router-chats'
import { hqRouterContext } from './hq-router-context'
import { hqResolveRouterScope, sharedRouterScope } from './hq-router-scope'
import {
  chatsStillScoped,
  hqRouterAdmission,
  requireCurrentRoute,
  manualHqPrompt,
  manualRouterPrompt,
  routerStartAllowed,
  routerTargetAllowed
} from './hq-router-guard'
import { routeHqIntake } from './hq-router'
import { hqTargetRoute } from './hq-router-hq-chat'
import { withNoChat } from './hq-router-fallback'
import { hqRouterIntakeDeps } from './register-hq-router'
import { routedCardInPrompt } from './hq-router-taken'
import { gateAndLogRoute } from './hq-router-auto-gate'
import { readHqRoute } from '../../shared/hq-router-model'

const now = Date.now()
const lead = 'aaaaaaaa-1111-2222-3333-444444444444'
const plans = new Map([
  [
    'support.md',
    [
      `Lead chat: acme/lead (${lead})`,
      '| # | Task | Project | Chat | Status |',
      '|---|---|---|---|---|',
      '| T1 | Resolve returns | support | open | active |'
    ].join('\n')
  ]
])
const card: HqIntake = {
  channel: 'D100',
  ts: '1800000000.123456',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'Can we enable integration for DEV-321?',
  links: ['https://acme.example/t/DEV-321'],
  files: [],
  permalink: null,
  at: now,
  project: null,
  repoId: null,
  summary: ''
}
const account = { provider: 'slack' as const, tenant: 'T1', account: 'owner', self: ['owner'] }
const space = {
  slug: 'work',
  name: 'Acme',
  color: '#aaa',
  messenger: 'slack',
  projects: ['support', 'integration'],
  repoIds: ['repo', 'api']
}
const placing = {
  spaces: [
    space,
    { ...space, slug: 'personal', messenger: 'other', projects: ['outside'], repoIds: ['off'] }
  ],
  groupRooms: new Map(),
  projectOfRepo: new Map([
    ['repo', 'support'],
    ['api', 'integration']
  ]),
  defaultRoom: null,
  complete: true
}
const pages: HqProjectPage[] = space.projects.map((slug, i) => ({
  slug,
  repoId: space.repoIds[i],
  status: 'active',
  group: null,
  title: slug,
  relations: []
}))
const scope = hqResolveRouterScope(placing, account, card.channel, [], null)!
let c: PulseCore
afterEach(() => c.close())

function setup() {
  c = new PulseCore(':memory:')
  const router = pulseRouter(() => c)
  const runtime = {
    pulseGetSession: (id: string) => getSession(c, id),
    pulseRouter: () => router,
    pulseIntake: () => intake(() => c),
    parts: { host: { openedAgentSessionRecordStore: () => null } }
  } as unknown as OrcaRuntimeService
  c.db
    .prepare(`INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at) VALUES
    (?, 'acme/lead','_all','HQ','working',1,?),
    ('old','acme/old','work','support','closed',1,2),
    ('archive','acme/archive','_all','HQ','closed',1,1),
    ('outside','private/secret','personal','outside','working',1,?),
    ('service','acme/service-secret','work','support','working',1,?),
    ('plain','acme/plain-secret','work','support','working',1,?),
    ('worker','acme/worker','work','integration','working',1,?)`)
    .run(lead, now, now, now, now, now - 20)
  c.db
    .exec(`INSERT INTO chat_roles(session_id,role,at) VALUES ('worker','worker',1), ('service','worker',1), ('outside','worker',1);
    INSERT INTO journal(id,at,workspace,kind,session_id,title,needs,source) VALUES
    ('a',${now},'personal','chat.report','worker','secret report','nobody','report'),
    ('b',${now},'work','chat.report','worker','approved report','nobody','report'),
    ('c',${now},'work','routing.action','service','opening','nobody','hq-routing');
    INSERT INTO people(id,name,slack_user_id,created_at,updated_at) VALUES ('other','Acme','U200',1,1);
    INSERT INTO waitings(id,project,title,direction,source,created_at,agent_session_id,person_id) VALUES
    ('one','support','DEV-321 secret question','on-them','agent',1,'old','other'),
    ('two','support','DEV-321 secret memo','on-me','agent',2,'archive',NULL),
    ('three','outside','DEV-321 secret project','on-them','agent',3,'outside','other');`)
  const model: string[] = []
  const route = async (draft = card, observe?: ReturnType<typeof observeRouter>) => {
    const waiting = router.roomWaitings(scope, draft.authorSlackId, now)
    const chats = hqRouterChats(runtime, now, null, null, null, {
      ...scope,
      focus: taskProjects(draft, waiting)
    })
    const result = await routeHqIntake(draft, {
      ...hqRouterContext(
        runtime,
        scope,
        draft,
        chats,
        waiting,
        pages,
        plans,
        null,
        observe?.candidates
      ),
      observe,
      jev: async (body) => {
        model.push(JSON.stringify(body))
        return null
      },
      fallback: async (prompt) => {
        model.push(prompt)
        return { ok: true, text: '{"target":1}' }
      },
      now: () => now
    })
    return gateAndLogRoute(
      { ...result, scope: scope.key },
      { router, mark: true, settings: {}, key: 'slack:D100:1' },
      now
    )
  }
  return { runtime, router, route, model }
}
it('uses a task in two old questions for other people to find a live HQ Lead, without exposing HQ reports or starting a chat', async () => {
  const { route, model, runtime } = setup()
  const result = await route()
  expect(runtime.pulseRouter().roomWaitings(scope, card.authorSlackId, now)).toHaveLength(2)
  expect(runtime.pulseRouter().roomTaskWaitings(scope)).toEqual([])
  expect(result).toMatchObject({ project: 'support', target: lead, askFirst: true, auto: false })
  expect(result.sendFirst).toBeFalsy()
  expect(model).toEqual([])
  expect(result.why).toContain('integration')
  const byLink = await route({ ...card, text: 'Can we enable integration?', authorSlackId: 'U200' })
  expect(byLink.target).toBe(lead)
  expect((await route({ ...card, text: 'DEV-322?', links: [] })).target).toBe('new')
  const saved = readHqRoute(JSON.parse(JSON.stringify(result)))
  expect(saved?.scope).toBe(scope.key)
  expect(
    hqIntakePrompt({ ...card, route: result }, { projectName: result.project, note: '' })
  ).not.toContain('secret')
  expect(routerTargetAllowed(runtime, scope, card, lead, plans, true)).toBe(true)
  expect(routerTargetAllowed(runtime, scope, card, lead, new Map(), true)).toBe(false)
  const old = {
    ...card,
    route: {
      ...result,
      scope: undefined,
      why: 'secret old hint',
      dmContext: ['Me: secret old message']
    }
  }
  const prompt = hqIntakePrompt(old, { projectName: 'support', note: 'review only' })
  expect(routedCardInPrompt(prompt, old)).toBe(true)
  const clean = manualRouterPrompt(prompt, old)
  expect(clean).not.toContain('secret')
  expect(clean).toContain(card.text)
  expect(clean).toContain('review only')
  c.db.prepare("UPDATE sessions SET workspace='personal' WHERE session_id=?").run(lead)
  expect(routerTargetAllowed(runtime, scope, card, lead, plans, true)).toBe(false)
})
it('does not guess when the ticket names unrelated work, even with the same author and one active worker', async () => {
  const { route, model } = setup()
  c.db.exec(
    "INSERT INTO waitings(id,project,title,direction,source,created_at,agent_session_id) VALUES('four','integration','DEV-321','on-them','agent',1,'worker')"
  )
  const result = await route()
  expect(result).toMatchObject({ manual: true, auto: false, askFirst: true, target: 'new' })
  expect(model).toEqual([])
})
it('keeps service chats, personal reports and unverified DM history out of both model requests and the forward', async () => {
  const { route, model, runtime } = setup()
  c.db.exec(`INSERT INTO conversations(id,key,title,session_id,created_at,last_at) VALUES
    ('a','slack:D100:1','personal','outside',1,${now}),
    ('b','slack:D100:2','in scope','worker',1,${now}),
    ('c','slack:D200:1','elsewhere','worker',1,${now});
    INSERT INTO conversation_messages(conversation_id,ts,direction,author_id,text,reader,at) VALUES
    ('a','1','in','U100','secret other room','slack',${now - 3}),
    ('b','1','in','U100','daily export','slack',${now - 2}),
    ('b','2','in','U200','secret other person','slack',${now - 1}),
    ('b','3','in','U100','secret future','slack',${now + 1}),
    ('c','1','in','U100','secret other DM','slack',${now - 1})`)
  const draft = { ...card, text: 'Please review the export', links: [] }
  const result = await route(draft)
  expect(model).toHaveLength(2)
  for (const prompt of [
    ...model,
    hqIntakePrompt({ ...draft, route: result }, { projectName: null, note: '' })
  ]) {
    expect(prompt).toContain('daily export')
    expect(prompt).not.toContain('secret')
  }
  expect(model[0]).toContain('approved report')
  expect(routerTargetAllowed(runtime, scope, draft, 'worker', plans)).toBe(true)
  const selected = [{ sessionId: 'worker', project: 'integration' }]
  expect(chatsStillScoped(runtime, scope, selected)).toBe(true)
  c.db.exec("UPDATE sessions SET project='support' WHERE session_id='worker'")
  expect(routerTargetAllowed(runtime, scope, { ...draft, route: result }, 'worker', plans)).toBe(
    false
  )
  c.db.exec("UPDATE sessions SET workspace='personal' WHERE session_id='worker'")
  expect(chatsStillScoped(runtime, scope, selected)).toBe(false)
  expect(routerTargetAllowed(runtime, scope, draft, 'worker', plans)).toBe(false)
})
it('holds a marked question and a task that conflicts with the current thread, even with one exact worker', async () => {
  const { route, router } = setup()
  c.db.exec("UPDATE sessions SET task_ref='DEV-456' WHERE session_id='worker'")
  const draft = { ...card, text: 'Is DEV-456 ready?', links: [] }
  expect(await route(draft)).toMatchObject({
    target: 'worker',
    manual: true,
    askFirst: true,
    auto: false
  })
  router.bindChoice({ channel: draft.channel, threadTs: '123.456', chat: 'outside', at: now - 1 })
  const conflict = await route({ ...draft, text: 'DEV-456 shipped', threadTs: '123.456' })
  expect(conflict).toMatchObject({ manual: true, target: 'new', auto: false })
  expect(conflict.sendFirst).toBeFalsy()
})
it('requires an unambiguous connected place and invalidates the binding on a room move', () => {
  setup()
  const both = { ...placing, spaces: placing.spaces.map((s) => ({ ...s, messenger: 'slack' })) }
  expect(hqResolveRouterScope(both, account, card.channel, [], null)).toBeNull()
  expect(hqResolveRouterScope(placing, account, card.channel, ['outside'], null)).toBeNull()
  expect(
    hqResolveRouterScope(placing, { ...account, account: 'another' }, card.channel, [], null)?.key
  ).not.toBe(scope.key)
  c.db.prepare("UPDATE sessions SET workspace='work' WHERE session_id=?").run(lead)
  syncWorks(c, [{ key: 'support', text: `Lead chat: (${lead})`, path: 'support.md', mtime: 1 }])
  const id = c.db.prepare("SELECT work_id FROM hq_work WHERE plan_key='support'").get()?.work_id
  expect(watch(c, account, 'C100', '1', String(id), 'work')).toBe(true)
  const service = intake(() => c)
  const matched = () => service.routeWatch(account, 'C100', '1')
  expect(service.routeWatch({ ...account, account: 'another' }, 'C100', '1')).toBeNull()
  expect(hqResolveRouterScope(both, account, 'C100', [], matched())?.watchedLead).toBe(lead)
  c.db.prepare("UPDATE sessions SET workspace='personal' WHERE session_id=?").run(lead)
  expect(hqResolveRouterScope(both, account, 'C100', [], matched())).toBeNull()
})

it('observes a named task and records its lead without the ticket or the room', async () => {
  const { route } = setup()
  const dir = mkdtempSync(join(process.cwd(), '.router-test-'))
  const secret = 'b'.repeat(32)
  try {
    const observer = observeRouter({
      ORCA_HQ_ROUTER_SHADOW_DIR: dir,
      ORCA_HQ_ROUTER_SHADOW_KEY: secret
    })!
    const result = await route(card, observer)
    expect(result.target).toBe(lead)
    await observer.record('dm', now, result, result)
    const folder = join(dir, 'router-observations')
    const raw = readFileSync(join(folder, readdirSync(folder)[0]), 'utf8')
    expect(JSON.parse(raw).candidates).toEqual([routingToken(secret, lead)])
    expect(raw).not.toMatch(/DEV-321|support|acme|aaaaaaaa|D100/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('allows an explicit new HQ chat with just the source and note, never an automatic fallback there', async () => {
  const { route } = setup()
  const result = await route()
  const ready = {
    ...card,
    project: 'support',
    repoId: 'repo',
    route: { ...result, why: 'private proposal', dmContext: ['Me: private history'] }
  }
  expect(routerStartAllowed(scope, ready, null, false)).toBe(false)
  expect(routerStartAllowed(scope, ready, 'api', false)).toBe(false)
  expect(routerStartAllowed(scope, ready, 'off', true)).toBe(false)
  expect(routerStartAllowed(scope, ready, 'repo', false)).toBe(true)
  expect(routerStartAllowed(scope, ready, null, true)).toBe(true)
  const prompt = manualHqPrompt(ready, { id: 'test', refId: null, note: 'Review only' })
  expect(prompt).toContain(card.text)
  expect(prompt).toContain('Review only')
  expect(prompt).not.toMatch(/private|acme.example/)
})

it('lets an explicit owner selection disambiguate two connected rooms without overriding a rule', () => {
  setup()
  const both = { ...placing, spaces: placing.spaces.map((s) => ({ ...s, tasks: 'clickup' })) }
  const click = { ...account, provider: 'clickup' as const }
  const select = (pick?: { room: string } | { repo: string }, projects: string[] = []) =>
    hqResolveRouterScope(both, click, 'clickup', projects, null, pick)
  expect(select()).toBeNull()
  expect(select({ room: 'work' })).toMatchObject({ room: 'work', dmHistory: false })
  expect(select({ repo: 'api' })).toMatchObject({ room: 'work' })
  expect(select({ room: 'unconnected' })).toBeNull()
  expect(select({ repo: 'unknown' })).toBeNull()
  expect(select({ room: 'work' }, ['outside'])?.room).toBe('personal')
  expect(select({ room: 'work' }, ['outside', 'support'])).toBeNull()
  expect(hqResolveRouterScope(both, click, 'clickup', [], false, { room: 'work' })).toBeNull()
})

it('checks the source after reading plans and validates the recipient again at admission', async () => {
  const { runtime } = setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  const resolve = vi.spyOn(source, 'readHqRouterScope')
  const direct = { ...card, text: 'Export details', links: [], directRequest: true as const }
  try {
    resolve.mockResolvedValueOnce(scope).mockResolvedValueOnce({ ...scope, key: 'changed' })
    expect(await hqRouterAdmission(runtime, () => folder, direct, 'manual', 'worker')).toBeNull()
    let active = true
    resolve.mockResolvedValue({ ...scope, currentSource: () => active })
    const allowed = await hqRouterAdmission(runtime, () => folder, direct, 'manual', 'worker')
    expect(allowed?.scope).toBe(scope.key)
    expect(await hqRouterAdmission(runtime, () => folder, direct, 'continue', 'worker')).toBeNull()
    const early = { ...direct, sourceScope: allowed?.scope }
    expect(
      await hqRouterAdmission(runtime, () => folder, early, 'continue', 'worker')
    ).not.toBeNull()
    expect(await hqRouterAdmission(runtime, () => folder, early, 'continue', 'outside')).toBeNull()
    active = false
    expect(() => requireCurrentRoute(allowed!)).toThrow()
    active = true
    c.db.exec("UPDATE sessions SET workspace='personal' WHERE session_id='worker'")
    expect(() => requireCurrentRoute(allowed!)).toThrow()
  } finally {
    resolve.mockRestore()
    rmSync(folder, { recursive: true, force: true })
  }
})

it('requires all message roots of a saved DM to agree before using its combined text', () => {
  setup()
  const group = { ...card, more: ['2', '3'] }
  expect(sharedRouterScope(group, () => scope)?.room).toBe('work')
  expect(sharedRouterScope(group, (root) => (root === '2' ? null : scope))).toBeNull()
  expect(
    sharedRouterScope(group, (root) => (root === '3' ? { ...scope, key: 'other' } : scope))
  ).toBeNull()
  expect(
    sharedRouterScope({ ...group, threadTs: '1' }, (root) => (root === '1' ? scope : null))?.room
  ).toBe('work')
})

it('invalidates a pending send if the provider or its live repo placement changes', () => {
  setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  try {
    const room = join(folder, 'workspaces', 'work')
    mkdirSync(room, { recursive: true })
    const file = join(room, 'workspace.yaml')
    writeFileSync(file, 'messenger: slack')
    const repo = { id: 'repo', projectGroupId: 'work' }
    setHqSpaceLiveGroups(() => ({ repos: [repo], groups: [] }))
    const stamp = hqPlacementRevision(folder)
    expect(hqPlacementRevision(folder)).toBe(stamp)
    repo.projectGroupId = 'personal'
    expect(hqPlacementRevision(folder)).not.toBe(stamp)
    repo.projectGroupId = 'work'
    writeFileSync(file, 'messenger: other')
    expect(hqPlacementRevision(folder)).not.toBe(stamp)
    const changed = hqPlacementRevision(folder)
    mkdirSync(join(folder, 'projects'))
    writeFileSync(join(folder, 'projects', 'acme.md'), '---\nproject: acme\n---')
    expect(hqPlacementRevision(folder)).not.toBe(changed)
  } finally {
    setHqSpaceLiveGroups(null)
    rmSync(folder, { recursive: true, force: true })
  }
})

it('only confirms an unscoped ClickUp card under the account and workspace that observed it', async () => {
  const { runtime } = setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  const viewer = { id: '1', username: 'Ann', email: null }
  const meta = vi.spyOn(clickUp, 'getStoredClickUpMetadata')
  const credential = vi.spyOn(clickUp, 'hasStoredClickUpCredential').mockReturnValue(true)
  const config = vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue({
    ...placing,
    spaces: placing.spaces.map((s) => ({ ...s, tasks: 'clickup' }))
  })
  const change = (id: string, workspace: string) =>
    meta.mockReturnValue({
      viewer: { ...viewer, id },
      version: 1,
      workspaces: [{ id: workspace, name: 'Acme' }],
      selectedWorkspaceId: workspace,
      updatedAt: 'today'
    })
  try {
    const item = {
      ...card,
      channel: 'clickup',
      ts: 'comment:1',
      permalink: 'https://app.clickup.com/t/demo?comment=1',
      sourceAccount: clickUpCardAccount({ id: '1', workspaceId: '10' })
    }
    const confirm = () =>
      hqRouterAdmission(runtime, () => folder, item, 'manual', 'worker', undefined, true)
    change('1', '10')
    const initial = await confirm()
    expect(initial).not.toBeNull()
    change('2', '10')
    expect(await confirm()).toBeNull()
    expect(initial?.current()).toBe(false)
    change('1', '20')
    expect(await confirm()).toBeNull()
    change('1', '10')
    expect(
      await hqRouterAdmission(
        runtime,
        () => folder,
        { ...item, sourceAccount: undefined },
        'manual',
        'worker',
        undefined,
        true
      )
    ).toBeNull()
    config.mockResolvedValue({
      ...placing,
      spaces: placing.spaces.map((s) => (s.slug === 'work' ? { ...s, tasks: 'clickup' } : s))
    })
    const verified = await source.readHqRouterScope(runtime, folder, item)
    expect(verified?.room).toBe('work')
    const review: HqIntake = {
      ...item,
      sourceScope: verified?.key,
      route: { ...hqUnassigned('Unassigned comment'), scope: verified?.key }
    }
    const admit = () => hqRouterAdmission(runtime, () => folder, review, 'triage', undefined, null)
    const fresh = await admit()
    expect(fresh?.current()).toBe(true)
    change('2', '10')
    expect(fresh?.current()).toBe(false)
    expect(await admit()).toBeNull()
  } finally {
    meta.mockRestore()
    credential.mockRestore()
    config.mockRestore()
    rmSync(folder, { recursive: true, force: true })
  }
})

it('admits an unassigned question only for internal HQ review with a stable, unique source', async () => {
  const { runtime, route } = setup()
  const draft: HqIntake = {
    ...card,
    text: 'Can you check DEV-567?',
    links: [],
    directRequest: true,
    via: 'mention'
  }
  const proposal = await route(draft)
  const request = { ...draft, route: { ...proposal, scope: scope.key } }
  const resolve = vi.spyOn(source, 'readHqRouterScope')
  const admit = (item: HqIntake) =>
    hqRouterAdmission(runtime, () => 'hq', item, 'triage', undefined, null)
  try {
    let current = true
    resolve.mockResolvedValue({ ...scope, currentSource: () => current })
    const accepted = await admit(request)
    expect(accepted?.current()).toBe(true)
    current = false
    expect(accepted?.current()).toBe(false)
    expect(
      await hqRouterAdmission(runtime, () => 'hq', request, 'start', undefined, null)
    ).toBeNull()
    current = true
    for (const blocked of [
      { ...request, waitingReview: ['pending'] },
      { ...request, text: 'Thanks!' },
      { ...request, text: 'Can you check? password=example' }
    ]) {
      expect(await admit(blocked)).toBeNull()
    }
    resolve.mockResolvedValue({ ...scope, dmHistory: false })
    expect(await admit(request)).toBeNull()
  } finally {
    resolve.mockRestore()
  }
})

it('lets the owner send a DM whose rule names a project outside every Slack room, for both a new and an existing chat', async () => {
  const { runtime } = setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  const mocks = [
    vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true),
    vi
      .spyOn(slackReader, 'getSlackReaderMetadata')
      .mockReturnValue({ teamId: 'T1', user: { id: 'owner' } } as never),
    vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null),
    vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue(placing)
  ]
  const rule = (project: string) =>
    c.db
      .prepare('INSERT OR REPLACE INTO ledger_rules(place,project,at) VALUES (?,?,1)')
      .run(`dm:${card.authorSlackId}`, project)
  const existing = () =>
    hqRouterAdmission(runtime, () => folder, card, 'manual', 'worker', undefined, true)
  const fresh = () =>
    hqRouterAdmission(runtime, () => folder, card, 'manual-start', undefined, 'api', true)
  try {
    rule('outside')
    expect(await source.readHqRouterScope(runtime, folder, card)).toBeNull()
    expect((await existing())?.room).toBe('work')
    expect((await fresh())?.room).toBe('work')
    expect(
      await hqRouterAdmission(runtime, () => folder, card, 'manual', 'worker', undefined, false)
    ).toBeNull()
    rule('support')
    const automatic = await source.readHqRouterScope(runtime, folder, card)
    expect(automatic?.placeProject).toBe('support')
    expect((await existing())?.scope).toBe(automatic?.key)
  } finally {
    mocks.forEach((mock) => mock.mockRestore())
    rmSync(folder, { recursive: true, force: true })
  }
})

it('sends to a chosen chat from another room', async () => {
  const { runtime } = setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  const mocks = [
    vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true),
    vi
      .spyOn(slackReader, 'getSlackReaderMetadata')
      .mockReturnValue({ teamId: 'T1', user: { id: 'owner' } } as never),
    vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null),
    vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue(placing)
  ]
  const pick = (draft: HqIntake, target: string, owner = true) =>
    hqRouterAdmission(runtime, () => folder, draft, 'manual', target, undefined, owner)
  try {
    const key = (await source.readHqRouterScope(runtime, folder, card))!.key
    const placed = { ...card, sourceScope: key }
    for (const draft of [card, placed]) {
      // 'outside' lives in another room, 'plain' has no role or task: both are the owner's to pick.
      expect((await pick(draft, 'outside'))?.current()).toBe(true)
      expect((await pick(draft, 'plain'))?.current()).toBe(true)
      expect(await pick(draft, 'old')).toBeNull()
      expect(await pick(draft, 'service')).toBeNull()
      expect(await pick(draft, 'missing')).toBeNull()
      expect(await pick(draft, 'outside', false)).toBeNull()
    }
  } finally {
    mocks.forEach((mock) => mock.mockRestore())
    rmSync(folder, { recursive: true, force: true })
  }
})

it('treats a rule naming HQ as a destination above the rooms: automatic only into the bound HQ chat, manual anywhere', async () => {
  const { runtime } = setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  const mocks = [
    vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true),
    vi
      .spyOn(slackReader, 'getSlackReaderMetadata')
      .mockReturnValue({ teamId: 'T1', user: { id: 'owner' } } as never),
    vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null),
    vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue(placing)
  ]
  const rule = (project: string) =>
    c.db
      .prepare('INSERT OR REPLACE INTO ledger_rules(place,project,at) VALUES (?,?,1)')
      .run(`dm:${card.authorSlackId}`, project)
  const routed = (key: string, extra = {}) =>
    ({
      ...card,
      newMark: true,
      route: { scope: key, target: 'new', askFirst: false, ...extra }
    }) as HqIntake
  const admit = (draft: HqIntake, check: 'send' | 'start', target?: string, repo?: string) =>
    hqRouterAdmission(runtime, () => folder, draft, check, target, repo)
  try {
    rule('HQ')
    const hq = (await source.readHqRouterScope(runtime, folder, card))!
    expect(hq.hqTarget).toBe(true)
    expect(hq.placeProject).toBeNull()
    expect(hq.room).toBe('work')
    const draft = routed(hq.key)

    // Router A T4c: an HQ rule starts the HQ chat itself, it never asks first.
    const unbound = hqTargetRoute(runtime, card, hq)
    expect(unbound).toMatchObject({ target: 'new', repoId: null, how: 'none' })
    expect(unbound.askFirst).toBeUndefined()
    expect(await admit(draft, 'send', lead)).toBeNull()
    c.db
      .prepare(
        "INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES (?, ?, ?, ?, ?, 'approve', 1)"
      )
      .run(card.channel, '1.1', card.ts, lead, lead)
    const bound = hqTargetRoute(runtime, card, hq)
    expect(bound).toMatchObject({ target: lead, scope: hq.key })
    expect(bound.askFirst).toBeUndefined()
    expect((await admit(draft, 'send', lead))?.room).toBe('work')
    expect(await admit(draft, 'send', 'worker')).toBeNull()
    expect(await admit(draft, 'start', undefined, 'api')).toBeNull()

    const manual = (target: string) =>
      hqRouterAdmission(runtime, () => folder, card, 'manual', target, undefined, true)
    expect((await manual('worker'))?.room).toBe('work')
    expect((await manual(lead))?.room).toBe('work')
    expect(
      (await hqRouterAdmission(runtime, () => folder, card, 'manual-start', undefined, null, true))
        ?.room
    ).toBe('work')
    expect(
      (await hqRouterAdmission(runtime, () => folder, card, 'manual-start', undefined, 'api', true))
        ?.room
    ).toBe('work')

    writeFileSync(join(folder, 'slack-channels.yaml'), 'channels:\n  D100: support\n')
    const two = (await source.readHqRouterScope(runtime, folder, card))!
    expect(two.hqTarget).toBe(true)
    expect(two.placeProject).toBe('support')
    const both = hqTargetRoute(runtime, card, two)
    expect(both).toMatchObject({ target: 'new', how: 'none' })
    expect(both.askFirst).toBeUndefined()
    expect(await admit(routed(two.key), 'send', lead)).toBeNull()
    expect(await admit(routed(two.key), 'start', undefined, 'repo')).toBeNull()
    expect((await manual('worker'))?.room).toBe('work')
    expect((await manual(lead))?.room).toBe('work')
  } finally {
    mocks.forEach((mock) => mock.mockRestore())
    rmSync(folder, { recursive: true, force: true })
  }
})

it('keeps the saved scope key of a card whose claim is a project of the room', () => {
  setup()
  const old = createHash('sha256')
    .update(
      JSON.stringify([
        'router-v5',
        'slack',
        'T1',
        'owner',
        'D100',
        'work',
        'support',
        null,
        ['integration', 'support'],
        ['api', 'repo']
      ])
    )
    .digest('hex')
  const resolved = hqResolveRouterScope(placing, account, 'D100', ['support'], null)
  expect(resolved?.key).toBe(old)
  expect(resolved?.hqTarget).toBe(false)
  expect(hqResolveRouterScope(placing, account, 'D100', ['HQ'], null)?.key).not.toBe(
    hqResolveRouterScope(placing, account, 'D100', [], null)?.key
  )
  expect(
    hqResolveRouterScope(placing, account, 'D100', ['HQ'], {
      room: 'work',
      work: 'work',
      lead,
      revision: 1
    })?.hqTarget
  ).toBe(false)
})

it('routes a marked HQ-rule message through the production entry point: send first only for a plain 👾 the anchor agrees with', async () => {
  const { runtime } = setup()
  const folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  const mocks = [
    vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true),
    vi
      .spyOn(slackReader, 'getSlackReaderMetadata')
      .mockReturnValue({ teamId: 'T1', user: { id: 'owner' } } as never),
    vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null),
    vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue(placing)
  ]
  c.db
    .prepare('INSERT OR REPLACE INTO ledger_rules(place,project,at) VALUES (?,?,1)')
    .run(`dm:${card.authorSlackId}`, 'HQ')
  c.db.exec(
    "INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at) VALUES ('folder','acme/hq-folder','_all',NULL,'working',1,1)"
  )
  c.db
    .prepare(
      "INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES (?, '1.1', ?, 'folder', 'folder', 'approve', 1)"
    )
    .run(card.channel, card.ts)
  let anchorTarget = 'folder'
  const wired = {
    ...runtime,
    pulseGetSession: runtime.pulseGetSession,
    pulseRouter: runtime.pulseRouter,
    pulseIntake: runtime.pulseIntake,
    pulseRouterAnchor: () => ({
      hint: () => ({
        ok: true,
        target: anchorTarget,
        chain: [],
        why: 'anchor',
        anchor: { via: 'thread' }
      })
    })
  } as unknown as OrcaRuntimeService
  const store = { getSettings: () => ({ hqPath: folder }), updateSettings() {} } as never
  const route = hqRouterIntakeDeps(store, wired, {} as never).route
  if (!route) {
    throw new Error('router off')
  }
  try {
    const plain = (await route(card, { mark: true }))!
    expect(plain).toMatchObject({ target: 'folder', hqTarget: true })
    expect(plain.sendFirst).toBe(true)
    const fresh = (await route({ ...card, newMark: true }, { mark: true }))!
    expect(fresh).toMatchObject({ target: 'new', repoId: null, hqTarget: true })
    expect(fresh.askFirst).toBeUndefined()
    expect(fresh.sendFirst).toBeUndefined()
    anchorTarget = 'worker'
    const conflict = (await route(card, { mark: true }))!
    expect(conflict.sendFirst).toBeUndefined()
    expect(conflict.askFirst).toBe(true)
    anchorTarget = 'outside'
    const hidden = (await route(card, { mark: true }))!
    expect(hidden.sendFirst).toBeUndefined()
    expect(hidden.anchor?.why).not.toContain('private/secret')
    expect(hidden.anchor?.target).not.toBe('outside')
    const placed = withNoChat(
      { ...card, project: 'support', repoId: 'repo', route: fresh },
      { gone: () => false, hqRepoId: () => null }
    )
    expect(placed.noChat).toMatchObject({ pick: 'hq', project: null })
  } finally {
    mocks.forEach((mock) => mock.mockRestore())
    rmSync(folder, { recursive: true, force: true })
  }
})
