import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HqRouterChat } from '../../shared/hq-router'
import { readHqRoute } from '../../shared/hq-router-model'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { routeHqIntake, type HqRouterDeps } from './hq-router'
import {
  hqRouterProjectDeps,
  hqRouterProjectList,
  noteRouteProjects,
  reviewWithProjects
} from './hq-router-route-projects'
import type { HqRouterScope } from './hq-router-scope'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'
import { hqRouterReview, hqRouterWork } from './hq-router-work'

const NOW = 1_800_000_000_000
const page = (slug: string, about: string) => ({
  slug,
  repoId: `repo-${slug}`,
  title: slug,
  status: 'active',
  group: null,
  relations: [],
  summary: about
})
const pages = [
  page('brain', 'One door to the company data: connects sources such as analytics.'),
  page('billing', 'Subscriptions and payments.'),
  page('support', 'Customer tickets.'),
  page('site', 'The public site.')
]
const labels = {
  projects: { brain: 'Acme Brain' },
  aliases: { brain: ['the data door'] }
}
const all = hqRouterProjectList(pages, labels)
const chat = (id: string, extra: Partial<HqRouterChat> = {}): HqRouterChat => ({
  sessionId: id,
  title: `Chat ${id}`,
  project: 'billing',
  repoId: 'repo-billing',
  role: 'worker',
  leadId: null,
  taskRef: null,
  lastReport: null,
  waitsOnAuthor: [],
  lastActivityAt: NOW - 1_000,
  ...extra
})
const draft = (extra: Partial<HqIntakeDraft> = {}): HqIntakeDraft => ({
  channel: 'D1',
  ts: '200.000001',
  threadTs: null,
  author: 'Ann',
  authorSlackId: 'U1',
  venue: 'dm',
  text: 'Подключи к брейну hotjar',
  links: [],
  files: [],
  permalink: null,
  at: NOW,
  ...extra
})
type Body = { questions: Record<string, { criteria: Record<string, string> }> }
/** Answers both questions; the project by its option number. */
const jevSays = (project: string, probabilities: Record<string, number>, target = 'new') =>
  vi.fn(async (_body: Record<string, unknown>) => ({
    answers: { target: { choice: target }, project: { choice: project, probabilities } }
  }))
const questionsOf = (jev: ReturnType<typeof jevSays>): string[][] =>
  jev.mock.calls.map(([body]) => Object.keys((body as Body).questions))
const deps = (extra: Partial<HqRouterDeps> = {}): HqRouterDeps => ({
  chats: () => [],
  crumb: () => null,
  boundChat: () => null,
  history: () => [],
  waitsOn: () => new Map(),
  jev: null,
  fallback: async () => ({ ok: false, error: 'off' }),
  projects: { known: [], all },
  timeoutMs: 30,
  now: () => NOW,
  ...extra
})
const slugs = (route: { projects?: { slug: string }[] } | null) =>
  route?.projects?.map((project) => project.slug)

describe('the projects of a route', () => {
  it('names the project when no chat is open, in one call, best first and three at most', async () => {
    const jev = jevSays('1', { '1': 0.6, '3': 0.1, '2': 0.2, '4': 0.05, none: 0.05 })
    const route = await routeHqIntake(draft(), deps({ jev }))
    expect(route.target).toBe('new')
    expect(route.projects).toEqual([
      { slug: 'brain', name: 'Acme Brain', repoId: 'repo-brain', share: 0.6 },
      { slug: 'billing', name: 'billing', repoId: 'repo-billing', share: 0.2 },
      { slug: 'support', name: 'support', repoId: 'repo-support', share: 0.1 }
    ])
    expect(questionsOf(jev)).toEqual([['project']])
    const { criteria } = (jev.mock.calls[0][0] as Body).questions.project
    expect(criteria['1']).toContain('the data door')
    expect(readHqRoute(JSON.parse(JSON.stringify(route)))?.projects).toEqual(route.projects)
  })

  it('asks for the project in the request that picks the chat, never a second time', async () => {
    const jev = jevSays('none', {})
    const chats = () => [chat('a'), chat('b')]
    const route = await routeHqIntake(draft(), deps({ jev, chats }))
    expect(route.projects).toBeUndefined()
    expect(questionsOf(jev)).toEqual([['target', 'project']])
    const topics = () => [
      { chat: 'a', text: 'x', at: NOW, source: 'message' as const },
      { chat: 'b', text: 'y', at: NOW, source: 'message' as const }
    ]
    const twice = jevSays('1', { '1': 0.9 }, 'nothing')
    const second = await routeHqIntake(
      draft(),
      deps({ jev: twice, chats, topics: topics as never })
    )
    expect(questionsOf(twice)).toEqual([['target', 'project'], ['target']])
    expect(slugs(second)).toEqual(['brain'])
  })

  it('takes an exact sign over the model and asks nothing then', async () => {
    const jev = jevSays('1', { '1': 1 })
    const known = hqRouterProjectDeps(
      draft(),
      { placeProject: 'support', watchedLead: null, focus: { tasks: [], projects: ['support'] } },
      all
    )
    expect(slugs(await routeHqIntake(draft(), deps({ jev, projects: known })))).toEqual(['support'])
    const bound = deps({
      jev,
      chats: () => [chat('a')],
      binding: () => ({ chat: 'a', source: 'choice' })
    })
    expect(slugs(await routeHqIntake(draft({ threadTs: '1.1' }), bound))).toEqual(['billing'])
    expect(jev).not.toHaveBeenCalled()
  })

  it('puts the rule of the place over a guessed chat, and offers none for a thread of an HQ chat', async () => {
    const jev = jevSays('1', { '1': 1 })
    const known = hqRouterProjectDeps(
      draft(),
      { placeProject: 'support', watchedLead: null, focus: undefined },
      all
    )
    const asking = chat('a', { waitsOnAuthor: ['Which export of hotjar?'] })
    const route = await routeHqIntake(
      draft({ text: 'The hotjar export, please' }),
      deps({ jev, projects: known, chats: () => [asking] })
    )
    expect(route).toMatchObject({ how: 'question', target: 'a' })
    expect(slugs(route)).toEqual(['support'])
    const hq = deps({
      jev,
      projects: known,
      chats: () => [chat('hq', { project: 'HQ', repoId: null })],
      binding: () => ({ chat: 'hq', source: 'choice' })
    })
    const bound = await routeHqIntake(draft({ threadTs: '1.1' }), hq)
    expect(bound).toMatchObject({ how: 'thread', target: 'hq' })
    expect(bound.projects).toBeUndefined()
    expect(jev).not.toHaveBeenCalled()
  })

  it('reads a review’s thread and asks the model on one clock', async () => {
    const jev = jevSays('1', { '1': 1 })
    const slow = () => new Promise<string[]>((resolve) => setTimeout(resolve, 200, ['a', 'b']))
    const read = { projects: { known: [], all }, jev, timeoutMs: 20 }
    const review = hqRouterReview('Check')
    expect(await reviewWithProjects(draft(), review, read, slow)).toEqual(review)
    expect(jev).not.toHaveBeenCalled()
    const quick = await reviewWithProjects(draft(), review, read, async () => ['one', 'hotjar two'])
    expect(slugs(quick)).toEqual(['brain'])
    expect(JSON.stringify(jev.mock.calls[0][0])).toContain('hotjar two')
  })

  it('reads the one task of a short message, not of a long one or of two', () => {
    const scope = {
      placeProject: null,
      watchedLead: null,
      focus: { tasks: ['DEV-101'], projects: ['billing'] }
    }
    const known = (text: string) =>
      hqRouterProjectDeps(draft({ text }), scope, all)?.known.map((project) => project.slug)
    expect(known('Is DEV-101 ready?')).toEqual(['billing'])
    expect(known(`DEV-101 ${'and more about the call '.repeat(20)}`)).toEqual([])
    expect(known('DEV-101 and DEV-102')).toEqual([])
  })

  it('offers none for a watched lead or a 🆕, and asks no model', async () => {
    const jev = jevSays('1', { '1': 1 })
    const scope = { placeProject: 'support', watchedLead: 'lead', focus: undefined }
    const watched = hqRouterProjectDeps(draft(), scope, all)
    expect(watched).toBeUndefined()
    const work = () => hqRouterReview('Check')
    expect((await routeHqIntake(draft(), deps({ jev, work, projects: watched }))).projects).toBe(
      undefined
    )
    const fresh = await routeHqIntake(draft({ newMark: true }), deps({ jev }))
    expect(fresh).toMatchObject({ how: 'new-mark' })
    expect(fresh.projects).toBeUndefined()
    expect(jev).not.toHaveBeenCalled()
  })

  it('keeps the card when the model fails or never answers', async () => {
    const work = () => hqRouterReview('Check the work')
    for (const jev of [
      () => Promise.reject(new Error('502')),
      () => new Promise<never>(() => {})
    ]) {
      const route = await routeHqIntake(draft(), deps({ jev, work }))
      expect(route).toMatchObject({ target: 'new', why: 'Check the work' })
      expect(route.projects).toBeUndefined()
      const review = await reviewWithProjects(
        draft(),
        work(),
        { projects: { known: [], all }, jev: () => Promise.reject(new Error('502')) },
        () => Promise.reject(new Error('no thread'))
      )
      expect(review).toEqual(work())
    }
  })

  it('reads a route stored before projects, and drops a broken field', () => {
    const old = JSON.parse(JSON.stringify(hqRouterReview('Check')))
    expect(readHqRoute(old)).toMatchObject({ target: 'new' })
    expect(readHqRoute(old)?.projects).toBeUndefined()
    expect(readHqRoute({ ...old, projects: [{ slug: 'brain' }, 7] })?.projects).toBeUndefined()
  })
})

it('long notes with five tasks are not addressed to the chat of one of them', async () => {
  const text = `Notes of the call. ${[1, 2, 3, 4, 5].map((n) => `DEV-10${n}: agreed.`).join(' ')}`
  const one = chat('one', { taskRef: 'DEV-103' })
  const work = (chats: HqRouterChat[]) =>
    hqRouterWork(
      draft({ text }),
      { watchedLead: null, placeProject: null } as HqRouterScope,
      [],
      chats,
      pages,
      () => [],
      []
    )
  expect(work([one])).toMatchObject({ target: 'new', askFirst: true, alternatives: [] })
  const whole = chat('whole', { taskRef: 'DEV-101 DEV-102 DEV-103 DEV-104 DEV-105' })
  expect(work([one, whole])?.alternatives.map((other) => other.sessionId)).toEqual(['whole'])
  const route = await routeHqIntake(draft({ text }), deps({ chats: () => [one] }))
  expect(route.target).toBe('new')
  expect(route.how).not.toBe('ref')
})

it('a ticket only the owner’s tasks name counts for the chat (S28)', () => {
  const work = (ownerTasks: string[]) =>
    hqRouterWork(
      draft({ text: 'Meeting notes: DEV-101', ownerTasks }),
      { watchedLead: null, placeProject: null } as HqRouterScope,
      [],
      [chat('one', { taskRef: 'DEV-101' })],
      pages,
      () => [],
      []
    )
  expect(work([])?.target).toBe('one')
  expect(work(['Ann - finish DEV-102'])).toMatchObject({ target: 'new', askFirst: true })
})

describe('the project journal', () => {
  let core: PulseCore
  afterEach(() => core.close())
  const rows = () => core.db.prepare('SELECT * FROM router_projects ORDER BY key').all()

  it('keeps the offer the owner chose from, and a choice made with none', () => {
    core = new PulseCore(':memory:')
    const router = pulseRouter(() => core)
    const offer = (slug: string) => [{ slug, name: slug, repoId: 'r', share: 0.5 }]
    router.logProjects('empty', [], 1)
    router.logProjects('a', offer('brain'), 1)
    router.logProjects('a', offer('site'), 2)
    router.logProjectChoice('a', 'billing', 3)
    router.logProjects('a', offer('support'), 4)
    router.logProjectChoice('b', 'brain', 5)
    expect(rows()).toEqual([
      {
        key: 'a',
        at: 2,
        offered: '[{"slug":"site","share":0.5}]',
        chosen: 'billing',
        chosen_at: 3
      },
      { key: 'b', at: 5, offered: '[]', chosen: 'brain', chosen_at: 5 }
    ])
  })

  it('a base made before the table gets it on open, and a failed write leaves the route', () => {
    const dir = mkdtempSync(join(process.cwd(), '.router-test-'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      core = new PulseCore(join(dir, 'pulse.db'))
      core.db.exec('DROP TABLE router_projects')
      const route = hqRouterReview('Check')
      const log = () => pulseRouter(() => core).logProjects('a', [], 1)
      expect(log).toThrow()
      expect(noteRouteProjects(route, log)).toBe(route)
      core.close()
      core = new PulseCore(join(dir, 'pulse.db'))
      expect(rows()).toEqual([])
    } finally {
      warn.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
