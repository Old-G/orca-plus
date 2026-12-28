import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readHqRoute } from '../../shared/hq-router-model'
import type { HqIntake } from '../../shared/hq-slack-intake'
import { appendChatEvent } from '../orca-plus/pulse/pulse-chat-events'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { intake } from '../orca-plus/pulse/pulse-intake'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { freshAnchorHint, recordAnchorHint } from '../orca-plus/pulse/pulse-router-anchor-hint'
import { routerDispatch } from '../orca-plus/pulse/pulse-router-dispatch'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import * as pages from '../hq-project-pages/hq-project-pages'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import * as slackBot from '../slack/slack-identity'
import * as slackReaderAccess from '../slack/slack-reader'
import * as slackReader from '../slack/slack-reader-token-store'
import { applyNoChat, withNoChat } from './hq-router-fallback'
import { hqRouterAdmission } from './hq-router-guard'
import { hqRouterUncertain } from './hq-router-triage'
import * as spaces from './hq-spaces'
import { hqRouterIntakeDeps } from './register-hq-router'

const root = '1800000000.000001'
const reply: HqIntake = {
  channel: 'D0ANN0001',
  ts: '1800000100.000001',
  threadTs: root,
  author: 'Ann',
  authorSlackId: 'U100',
  venue: 'dm',
  text: 'It is on the list',
  links: [],
  files: [],
  permalink: null,
  at: 1_800_000_100_000,
  project: null,
  repoId: null,
  summary: ''
}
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

let c: PulseCore
let thread: { ts: string; text: string; mine: boolean }[] | null
let folder: string
let runtime: OrcaRuntimeService
let deps: ReturnType<typeof hqRouterIntakeDeps>
const open = Date.now()

function chat(
  id: string,
  over: {
    room?: string
    project?: string
    state?: string
    /** Null: a chat of its own, with no part in a plan. */
    role?: string | null
    task?: string
  } = {}
): void {
  const room = over.room ?? 'work'
  c.db
    .prepare(
      `INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at,task_ref)
       VALUES (?,?,?,?,?,1,?,?)`
    )
    .run(
      id,
      `acme/${id}`,
      room,
      over.project ?? (room === '_all' ? 'HQ' : 'support'),
      over.state ?? 'working',
      open,
      over.task ?? null
    )
  if (over.role !== null) {
    c.db
      .prepare('INSERT INTO chat_roles(session_id,role,at) VALUES (?,?,1)')
      .run(id, over.role ?? 'worker')
  }
}
/** Our message in the thread, as an approved send leaves it: the event and the binding. */
function sent(id: string, ts = root): void {
  const at = Math.round(Number(ts) * 1000)
  appendChatEvent(c, {
    kind: 'send',
    at,
    sessionId: id,
    channel: reply.channel,
    ts,
    threadTs: ts === root ? null : root,
    dedupe: `send:${ts}`
  })
  c.db
    .prepare(
      "INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES (?, ?, ?, ?, ?, 'approve', ?)"
    )
    .run(reply.channel, ts, root, id, id, at)
}
const handedTo = (from: string, to: string): void =>
  void c.db.prepare('UPDATE sessions SET parent_session_id = ? WHERE session_id = ?').run(from, to)
const close = (id: string): void =>
  void c.db
    .prepare(
      "UPDATE sessions SET state = 'closed', worktree_id = 'repo::/w/acme' WHERE session_id = ?"
    )
    .run(id)
const rule = (project: string): void =>
  void c.db
    .prepare('INSERT OR REPLACE INTO ledger_rules(place,project,at) VALUES (?,?,1)')
    .run(`dm:${reply.authorSlackId}`, project)
const route = async (over: Partial<HqIntake> = {}) =>
  (await deps.route!({ ...reply, ...over }, { mark: true }))!
const chosenChat = (id: string): void =>
  c.db.exec(
    `INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES ('D0ANN0001','choice:${root}','${root}','${id}','${id}','choice',1)`
  )
/** The card keeps its route, and the owner's «Send» reaches its target. */
async function sendable(card: HqIntake): Promise<boolean> {
  const kept = await deps.routeAllowed!(card)
  return (
    kept && !!(await hqRouterAdmission(runtime, () => folder, card, 'manual', card.route!.target))
  )
}

beforeEach(() => {
  c = new PulseCore(':memory:')
  folder = mkdtempSync(join(process.cwd(), '.router-test-'))
  mkdirSync(join(folder, 'projects'))
  mkdirSync(join(folder, 'runs'))
  vi.spyOn(slackReader, 'hasSlackReaderToken').mockReturnValue(true)
  vi.spyOn(slackReader, 'getSlackReaderMetadata').mockReturnValue({
    teamId: 'T1',
    user: { id: 'owner' }
  } as never)
  vi.spyOn(slackBot, 'slackIdentity').mockReturnValue(null)
  thread = [{ ts: reply.ts, text: reply.text, mine: false }]
  vi.spyOn(slackReaderAccess, 'withSlackReader').mockImplementation(async () => thread as never)
  vi.spyOn(spaces, 'readHqSpacePlacing').mockResolvedValue(placing)
  vi.spyOn(pages, 'listHqProjectPages').mockResolvedValue([])
  const router = pulseRouter(() => c)
  runtime = {
    pulseGetSession: (id: string) => getSession(c, id),
    pulseRouter: () => router,
    pulseIntake: () => intake(() => c),
    openedAgentSessionRecordStore: () => null,
    pulseChats: () => ({ taskLocks: () => [] }),
    pulseLiveSessionOf: (id: string) => id,
    pulseRouterAnchor: () => ({
      hint: (lookup: never, at: number) => recordAnchorHint(c, lookup, at),
      fresh: (lookup: never, at: number) => freshAnchorHint(c, lookup, at),
      dispatch: (hint: never, answer: never) => routerDispatch(c, hint, answer)
    })
  } as unknown as OrcaRuntimeService
  const store = {
    getSettings: () => ({ hqPath: folder }),
    getWorkspaceSession: () => ({}),
    updateSettings() {}
  } as never
  deps = hqRouterIntakeDeps(store, runtime, {} as never)
})
afterEach(() => {
  vi.restoreAllMocks()
  c.close()
  rmSync(folder, { recursive: true, force: true })
})

it('a task number in the answer does not outrank who asked; the task’s chat stays an alternative', async () => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  sent('asker')
  const got = await route({ text: 'Same as in DEV-321' })
  expect(got).toMatchObject({ target: 'asker', how: 'anchor', auto: false })
  expect(got.sendFirst).toBeUndefined()
  expect(await sendable({ ...reply, text: 'Same as in DEV-321', route: got })).toBe(true)
})

it('the asker is closed: its open successor takes the answer; with none it is offered to reopen', async () => {
  chat('asker')
  chat('asker-2')
  handedTo('asker', 'asker-2')
  close('asker')
  sent('asker')
  const got = await route()
  expect(got.target).toBe('asker-2')
  expect(await sendable({ ...reply, route: got })).toBe(true)
  expect(got.reopen).toBeUndefined()
  close('asker-2')
  expect(await route()).toMatchObject({ target: 'asker-2', reopen: true, auto: false })
})

it.each(['HQ', 'support'])(
  'a one-off chat of a Lead’s work, a place of %s: the thread’s own chat keeps the answer, and it waits for Send',
  async (place) => {
    rule(place)
    chat('parent', { room: '_all', role: 'lead' })
    chat('one-off', { room: '_all', task: 'DEV-9' })
    c.db.exec(
      "INSERT INTO chat_links(session_id,parent_session_id,via,at) VALUES ('one-off','parent','launch',1)"
    )
    sent('one-off')
    c.db.exec("UPDATE router_bindings SET task = 'parent'")
    const got = await route()
    expect(got).toMatchObject({ target: 'parent', how: 'thread', auto: false })
    expect(got.sendFirst).toBeUndefined()
    expect(got.exact).toBeUndefined()
    expect(got.alternatives.map((other) => other.sessionId)).toContain('one-off')
    expect(await sendable({ ...reply, route: got })).toBe(true)
    expect(await sendable({ ...reply, route: { ...got, target: 'one-off' } })).toBe(true)
  }
)

it('a one-off chat of another work, the thread bound to no open chat for sure: the answer goes to it and waits for Send', async () => {
  chat('parent')
  c.db
    .exec(`INSERT INTO sessions(session_id,address,workspace,project,state,opened_at,last_activity_at,task_ref)
    VALUES ('one-off','acme/one-off','work','support','working',1,${open},'DEV-9');
    INSERT INTO chat_links(session_id,parent_session_id,via,at) VALUES ('one-off','parent','launch',1)`)
  sent('one-off')
  c.db.exec("UPDATE router_bindings SET task = 'parent'")
  const got = await route()
  expect(got).toMatchObject({ target: 'one-off', how: 'anchor', auto: false })
  expect(got.sendFirst).toBeUndefined()
  expect(got.alternatives.map((other) => other.sessionId)).toEqual(['parent'])
})

it.each([
  ['HQ', { room: '_all' }, { room: '_all', task: 'DEV-9' }],
  ['the room', {}, { task: 'DEV-9' }],
  ['the room, a chat with no role', {}, { role: null }]
])('a one-off asker in a thread tied to a Lead waits for Send', async (_place, lead, asker) => {
  chat('parent', { ...lead, role: 'lead' })
  chat('one-off', asker)
  c.db.exec(
    "INSERT INTO chat_links(session_id,parent_session_id,via,at) VALUES ('one-off','parent','launch',1)"
  )
  sent('one-off')
  c.db.exec("UPDATE router_bindings SET task = 'parent'")
  const got = await route()
  expect(got).toMatchObject({ auto: false })
  expect(got.sendFirst).toBeUndefined()
  // Why read back: the card keeps its route across a restart.
  const card = { ...reply, route: readHqRoute(JSON.parse(JSON.stringify(got)))! }
  expect(hqRouterUncertain(card)).toBe(false)
  expect(await sendable(card)).toBe(true)
})

it('two chats wrote in the thread: the last before the answer, never a later one', async () => {
  for (const id of ['first', 'second', 'late']) {
    chat(id)
  }
  sent('first')
  sent('second', '1800000050.000001')
  sent('late', '1800000200.000001')
  expect((await route()).target).toBe('second')
})

it('the owner’s own choice for the thread is above who asked', async () => {
  chat('asker')
  chat('chosen')
  sent('asker')
  chosenChat('chosen')
  expect(await route()).toMatchObject({ target: 'chosen', auto: false, exact: true })
})

it('an answer that links an earlier message of ours is not addressed to a later sender', async () => {
  chat('first')
  chat('second')
  sent('first')
  sent('second', '1800000050.000001')
  const link = (ts: string): string[] => [
    `https://acme.slack.com/archives/${reply.channel}/p${ts.replace('.', '')}`
  ]
  const got = await route({ links: link(root) })
  expect(got.target).not.toBe('second')
  expect(got.sendFirst).not.toBe(true)
  expect((await route({ links: link('1800000050.000001') })).target).toBe('second')
})

it('its chat closes before the card is saved: no other chat takes the answer by itself', async () => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  sent('asker')
  const text = 'Same as in DEV-321'
  const card = { ...reply, text, route: await route({ text }) }
  expect(card.route).toMatchObject({ target: 'asker', how: 'anchor' })
  const cards = new Map([['card', card as HqIntake]])
  const start = vi.fn()
  const poll = {
    autoOn: () => true,
    triageSince: () => 0,
    gone: () => true,
    hqRepoId: () => null,
    freePercent: () => 100,
    minFree: () => 0,
    start,
    sends: () => [],
    recordSend: () => undefined,
    markAuto: () => undefined,
    rewriteOutcome: () => undefined,
    now: () => reply.at
  } as never
  await applyNoChat(cards, new Map(), new Set(), poll)
  // The next poll reads the card as it was saved: no chat, and raised before.
  await applyNoChat(cards, new Map([['card', true]]), new Set(), poll)
  expect(start).not.toHaveBeenCalled()
  expect(cards.get('card')?.noChat).toBeTruthy()
})

it('an HQ rule, a link to an earlier message of ours: the later sender never gets it without Send', async () => {
  rule('HQ')
  chat('first', { room: '_all', role: 'lead' })
  chat('second', { room: '_all', role: 'lead' })
  sent('first')
  sent('second', '1800000050.000001')
  const link = (ts: string): string[] => [
    `https://acme.slack.com/archives/${reply.channel}/p${ts.replace('.', '')}`
  ]
  const held = { askFirst: true, guessedChat: true, auto: false }
  expect(await route({ links: link(root) })).toMatchObject({ target: 'second', ...held })
  close('first')
  expect(await route({ links: link(root) })).toMatchObject({ target: 'second', ...held })
  expect((await route({ links: link('1800000050.000001') })).askFirst).not.toBe(true)
  expect((await route()).askFirst).not.toBe(true)
})

it('a card made without the owner’s mark gets the same address', async () => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  sent('asker')
  const got = await deps.route!({ ...reply, text: 'Same as in DEV-321' })
  expect(got).toMatchObject({ target: 'asker', auto: false, exact: true })
})

it('exact is only for a proved address: the owner’s own later line leaves the chat, not the word', async () => {
  chat('asker')
  sent('asker')
  expect(await route()).toMatchObject({ target: 'asker', exact: true })
  const byHand = { ts: '1800000060.000001', text: 'I will check', mine: true }
  thread = [...thread!, byHand]
  const after = await route()
  expect(after.target).toBe('asker')
  expect(after.exact).toBeUndefined()
  // Read to its end no more, or not at all: nothing is proved.
  for (const cut of [[], null]) {
    thread = cut
    expect((await route()).exact).toBeUndefined()
  }
})

it('an unreadable plan keeps the HQ rule’s own route', async () => {
  rule('HQ')
  chat('asker')
  sent('asker')
  rmSync(folder, { recursive: true, force: true })
  expect(await route().catch(() => 'threw')).not.toBe('threw')
})

it('a rule names HQ, the asker is a room chat or a Lead that handed over: the answer goes back to it', async () => {
  rule('HQ')
  chat('asker')
  sent('asker')
  const room = await route()
  expect(room).toMatchObject({ target: 'asker', how: 'anchor', auto: false })
  expect(await sendable({ ...reply, route: room })).toBe(true)

  chat('lead-1', { room: '_all', role: 'lead', state: 'closed' })
  chat('lead-2', { room: '_all', role: 'lead' })
  c.db.exec(
    "INSERT INTO lead_handovers (from_lead, to_lead, to_session_id, at) VALUES ('lead-1','acme/lead-2','lead-2',2)"
  )
  sent('lead-1', '1800000050.000001')
  const lead = await route()
  expect(lead.target).toBe('lead-2')
  expect(await sendable({ ...reply, route: lead })).toBe(true)
})

it('a Lead asked in a room’s place: the card names it and «Send» accepts it', async () => {
  rule('support')
  chat('lead-1', { room: '_all', role: 'lead' })
  chat('worker', { task: 'DEV-321' })
  sent('worker', '1800000040.000001')
  sent('lead-1', '1800000050.000001')
  const got = await route({ text: 'Done for DEV-321' })
  expect(got.target).toBe('lead-1')
  expect(await sendable({ ...reply, text: 'Done for DEV-321', route: got })).toBe(true)
})

it('a chat of another room is not named', async () => {
  chat('outside', { room: 'personal', project: 'outside' })
  sent('outside')
  const got = await route()
  expect(got).toMatchObject({ target: 'new', askFirst: true })
  expect(JSON.stringify(got)).not.toContain('acme/outside')
})

it('a question to the owner himself still waits for him, with who asked as its address', async () => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  sent('asker')
  const got = await deps.route!(
    { ...reply, text: 'Can you approve DEV-321?' },
    { mark: true, manual: true }
  )
  expect(got).toMatchObject({ target: 'asker', auto: false, manual: true })
  expect(got!.sendFirst).not.toBe(true)
})

/** Our open question to Ann, asked by the chat at `place`. */
function asks(id: string, place: string): void {
  c.db
    .exec(`INSERT OR IGNORE INTO people(id,name,slack_user_id,created_at,updated_at) VALUES ('ann','Ann','U100',1,1);
    INSERT INTO waitings(id,project,title,direction,source,source_ref,created_at,agent_session_id,person_id)
    VALUES ('q-${id}','support','DEV-321: is the vendor on the list','on-them','agent','${place}',1,'${id}','ann')`)
}
/** Our message in the DM itself, outside any thread. */
function wrote(id: string, ts: string, threadTs: string | null = null): void {
  appendChatEvent(c, {
    kind: 'send',
    at: Math.round(Number(ts) * 1000),
    sessionId: id,
    channel: reply.channel,
    ts,
    threadTs,
    dedupe: `send:${ts}`
  })
}

it('an old question asked elsewhere takes no DM answer unless their words name it', async () => {
  chat('asker')
  asks('asker', 'clickup:DEV-321:900')
  const short = await route({ threadTs: null, text: 'Yes, ok' })
  expect(short).toMatchObject({ target: 'new', auto: false })
  const named = await route({ threadTs: null, text: 'The vendor is already on that list' })
  expect(named).toMatchObject({ target: 'asker', how: 'question' })
})

it('our own words above their answer in a thread name no old question', async () => {
  chat('asker')
  chat('other')
  asks('asker', 'clickup:DEV-321:900')
  const ours = 'Ann, the vendor list is ready: please merge the change'
  thread = [
    { ts: root, text: ours, mine: true },
    { ts: reply.ts, text: 'Merged, thanks', mine: false }
  ]
  const unmarked = (text: string) => deps.route!({ ...reply, text })
  expect((await unmarked('Merged, thanks'))!.how).not.toBe('question')
  expect(await unmarked('The vendor is already on that list')).toMatchObject({
    target: 'asker',
    how: 'question'
  })
})

it('a question that is our last message in the DM takes a short answer; one with a later message of ours does not', async () => {
  chat('asker')
  chat('later')
  asks('asker', `slack:D0ANN0001:${root}`)
  wrote('asker', root)
  expect(await route({ threadTs: null, text: 'Yes, ok' })).toMatchObject({
    target: 'asker',
    how: 'question'
  })
  expect((await route({ threadTs: null, text: 'Yes, ok', ownerSpoke: true })).how).not.toBe(
    'question'
  )
  wrote('later', '1800000050.000001')
  expect((await route({ threadTs: null, text: 'Yes, ok' })).how).not.toBe('question')
})

it('a question asked inside a DM thread takes no answer from the DM itself, nor hides the one asked there', async () => {
  const short = { threadTs: null, text: 'Yes, ok' }
  const inThread = '1800000050.000001'
  chat('asker')
  asks(
    'asker',
    `https://acme.slack.com/archives/D0ANN0001/p${inThread.replace('.', '')}?thread_ts=${root}`
  )
  wrote('asker', inThread, root)
  expect((await route(short)).how).not.toBe('question')
  // The thread hangs under our own message: still not asked in the DM itself.
  c.db.exec(`UPDATE waitings SET source_ref = 'slack:D0ANN0001:${root}', sent_ts = '${inThread}'`)
  wrote('asker', root)
  expect((await route(short)).how).not.toBe('question')
  c.db.exec(`UPDATE waitings SET sent_ts = '${root}'`)
  expect(await route(short)).toMatchObject({ target: 'asker', how: 'question' })
})

it('a question asked in another thread of the DM does not take this thread’s answer', async () => {
  chat('asker')
  asks('asker', 'slack:D0ANN0001:1790000000.000001')
  expect((await route({ text: 'Yes, ok' })).how).not.toBe('question')
  c.db.exec(`UPDATE waitings SET source_ref='slack:D0ANN0001:${root}'`)
  expect(await route({ text: 'Yes, ok' })).toMatchObject({ target: 'asker', how: 'question' })
})

it('who wrote last in a DM is only offered on the card, never its address', async () => {
  for (const id of ['writer', 'busy-1', 'busy-2', 'busy-3']) {
    chat(id)
  }
  c.db.exec(
    "UPDATE sessions SET last_activity_at = last_activity_at - 60000 WHERE session_id = 'writer'"
  )
  wrote('writer', root)
  const card = { ...reply, threadTs: null, text: 'The parcels arrive on Monday morning' }
  const got = await route(card)
  expect(got).toMatchObject({ target: 'new', auto: false })
  expect(got.sendFirst).toBeUndefined()
  expect(got.alternatives[0]?.sessionId).toBe('writer')
  expect(await deps.routeAllowed!({ ...card, route: got })).toBe(true)
  expect(await sendable({ ...card, route: { ...got, target: 'writer' } })).toBe(true)
})

it('an HQ rule and a marked answer to a chat of another room: the card keeps its route', async () => {
  rule('HQ')
  chat('outside', { room: 'personal', project: 'outside' })
  sent('outside')
  const got = await route()
  expect(got).toMatchObject({ hqTarget: true, auto: false })
  expect(JSON.stringify(got)).not.toContain('acme/outside')
  expect(await deps.routeAllowed!({ ...reply, route: got })).toBe(true)
})

it('a chat with no role and no task asked: its thread’s answer goes to it, on Send only', async () => {
  chat('plain', { role: null })
  chat('worker')
  sent('plain')
  const got = await route()
  expect(got).toMatchObject({ target: 'plain', how: 'anchor', auto: false, exact: true })
  expect(got.autoClass ?? null).toBeNull()
  expect(got.sendFirst).toBeUndefined()
  const card = { ...reply, route: got }
  expect(await sendable(card)).toBe(true)
  expect(await hqRouterAdmission(runtime, () => folder, card, 'send', 'plain')).toBeFalsy()
  // Another thread's card never takes it.
  const elsewhere = { ...reply, threadTs: '1790000000.000001' }
  expect(
    await hqRouterAdmission(runtime, () => folder, { ...elsewhere, route: got }, 'manual', 'plain')
  ).toBeFalsy()
})

it('a chat with no role asked in a place an HQ rule names: «Send» reaches it', async () => {
  rule('HQ')
  chat('plain', { role: null })
  sent('plain')
  const got = await route()
  expect(got).toMatchObject({ target: 'plain', hqTarget: true, auto: false })
  expect(await sendable({ ...reply, route: got })).toBe(true)
})

it('a chat with no role that is a reviewer, of another room or a service chat is no address', async () => {
  chat('plain', { role: null })
  sent('plain')
  expect((await route()).target).toBe('plain')
  vi.spyOn(runtime.pulseRouter(), 'serviceChat').mockReturnValue(true)
  expect((await route()).target).toBe('new')
  vi.mocked(runtime.pulseRouter().serviceChat).mockRestore()
  c.db.exec("INSERT INTO chat_roles(session_id,role,at) VALUES ('plain','review',1)")
  expect((await route()).target).toBe('new')
  c.db.exec("DELETE FROM chat_roles; UPDATE sessions SET workspace = 'personal'")
  expect((await route()).target).toBe('new')
})

/** The owner's own click on the card. */
const pick = (card: HqIntake, chat: string) =>
  hqRouterAdmission(runtime, () => folder, card, 'manual', chat, undefined, true)

it.each([
  ['a worker', { role: 'worker' }],
  ['a chat with no role', { role: null }],
  ['an HQ chat', { room: '_all', role: 'lead' }]
])(
  '%s asked and is closed, nobody carries it on: the card offers to reopen it, on Send only',
  async (_who, over) => {
    chat('asker', over)
    close('asker')
    sent('asker')
    const text = 'Same as last week'
    const got = await route({ text })
    expect(got).toMatchObject({ target: 'asker', how: 'anchor', auto: false, reopen: true })
    expect(got.autoClass ?? null).toBeNull()
    expect(got.sendFirst).toBeUndefined()
    expect(readHqRoute(JSON.parse(JSON.stringify(got)))?.reopen).toBe(true)
    const card = { ...reply, text, route: got }
    expect(await sendable(card)).toBe(true)
    // Why twice: the row stays closed until the reopened chat ends its first turn.
    const admission = await pick(card, 'asker')
    expect(admission?.current()).toBe(true)
    expect(admission?.current()).toBe(true)
    for (const check of ['send', 'continue'] as const) {
      expect(await hqRouterAdmission(runtime, () => folder, card, check, 'asker')).toBeNull()
    }
    c.db.exec("UPDATE sessions SET state = 'working' WHERE session_id = 'asker'")
    expect(await pick(card, 'asker')).toBeTruthy()
  }
)

it('a closed asker is not reopened once another chat carries its work on, nor for another thread', async () => {
  chat('asker')
  close('asker')
  sent('asker')
  const card = { ...reply, route: await route() }
  const admission = await pick(card, 'asker')
  expect(admission?.current()).toBe(true)
  const elsewhere = { ...card, threadTs: '1790000000.000001' }
  expect(await pick(elsewhere, 'asker')).toBeNull()
  chat('asker-2')
  handedTo('asker', 'asker-2')
  expect(admission?.current()).toBe(false)
  expect(await pick(card, 'asker')).toBeNull()
  expect((await route()).target).toBe('asker-2')
})

it('a closed service chat, reviewer or chat of another room is never offered to reopen', async () => {
  chat('asker', { role: null })
  close('asker')
  sent('asker')
  const card = { ...reply, route: await route() }
  expect(card.route.target).toBe('asker')
  const refused = async (): Promise<void> => {
    expect((await route()).target).toBe('new')
    expect(await pick(card, 'asker')).toBeNull()
  }
  const service = vi.spyOn(runtime.pulseRouter(), 'serviceChat').mockReturnValue(true)
  await refused()
  service.mockRestore()
  c.db.exec("INSERT INTO chat_roles(session_id,role,at) VALUES ('asker','review',1)")
  await refused()
  c.db.exec("DELETE FROM chat_roles; UPDATE sessions SET workspace = 'personal'")
  await refused()
})

it.each([
  [
    'the thread is about another task',
    [{ ts: root, text: 'DEV-111: keep the column?', mine: true }]
  ],
  ['the thread could not be read', null]
])('a marked answer names a task, but %s: the closed asker keeps it', async (_why, before) => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  close('asker')
  sent('asker')
  const text = 'Same as in DEV-321'
  thread = before && [...before, { ts: reply.ts, text, mine: false }]
  expect(await route({ text })).toMatchObject({ target: 'asker', reopen: true, auto: false })
})

const asked = { ts: root, text: 'Roll the column back?', mine: true }
const answer = (text: string) => ({ ts: reply.ts, text, mine: false })
const after = { ts: '1800000200.000001', text: 'By the way, DEV-321 is on the list', mine: false }

it.each([false, true])(
  'a task named only in the thread leaves the answer with who asked (marked: %s)',
  async (mark) => {
    chat('asker')
    chat('task-chat', { project: 'integration', task: 'DEV-321' })
    close('asker')
    sent('asker')
    const text = 'Yes, roll it back'
    thread = [asked, answer(text), after]
    const card = { ...reply, text }
    const got = (await deps.route!(card, { mark }))!
    expect(got).toMatchObject({ target: 'asker', reopen: true, auto: false })
    expect(await sendable({ ...card, route: got })).toBe(true)
  }
)

it.each([
  ['the answer and the thread name different tasks', 'DEV-321 is done', 'DEV-111: keep it?', false],
  ['the answer and the thread name different tasks', 'DEV-321 is done', 'DEV-111: keep it?', true],
  ['no task is named', 'Yes, roll it back', 'Keep it?', false],
  ['no task is named', 'Yes, roll it back', 'Keep it?', true]
])('%s: the closed asker keeps the answer (%s, %s, marked: %s)', async (_why, text, ours, mark) => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  close('asker')
  sent('asker')
  thread = [{ ...asked, text: ours }, answer(text)]
  const got = (await deps.route!({ ...reply, text }, { mark }))!
  expect(got).toMatchObject({ target: 'asker', reopen: true, auto: false })
})

const git = 'https://git.example.com/acme/api/-/merge_requests/4512'
it.each([
  ['a task', 'DEV-321', 'DEV-321 is done'],
  ['an MR', '!4512', 'Please fix !4512'],
  ['a branch', 'fix/roll-back', 'Please rebase fix/roll-back'],
  [
    'a branch and the MR of one work',
    'fix/roll-back PR #4512',
    'Rebase fix/roll-back, merge PR #4512'
  ],
  ['an MR by its link', git, `Please fix ${git}`]
])(
  'the answer itself names %s: the closed asker keeps it, the chat of that work is the first other choice',
  async (_kind, ref, text) => {
    chat('other')
    chat('another')
    chat('asker')
    chat('work-chat', { project: 'integration', task: ref })
    close('asker')
    sent('asker')
    thread = [asked, answer(text)]
    for (const mark of [false, true]) {
      const card = { ...reply, text, links: text.includes(git) ? [git] : [] }
      const got = (await deps.route!(card, { mark }))!
      expect(got).toMatchObject({ target: 'asker', reopen: true, auto: false })
      expect(got.sendFirst).toBeUndefined()
      expect(got.alternatives[0]?.sessionId).toBe('work-chat')
      const kept = { ...card, route: got }
      expect(hqRouterUncertain(kept)).toBe(false)
      expect(await sendable(kept)).toBe(true)
      expect((await pick(kept, 'work-chat'))?.current()).toBe(true)
    }
  }
)

it('a linked MR: the chat of that repository goes first, one of the same number elsewhere is not offered', async () => {
  chat('work-chat', { project: 'integration', task: git })
  chat('asker')
  chat('number-only', { task: '!4512' })
  chat('elsewhere', { task: 'https://github.com/acme/web/pull/4512' })
  close('asker')
  sent('asker')
  const got = await route({ text: `Please fix ${git}`, links: [git] })
  expect(got).toMatchObject({ target: 'asker', reopen: true })
  expect(got.alternatives.map((other) => other.sessionId)).toEqual(['work-chat', 'number-only'])
})

it('a chat with the same MR number under another repository still holds the send', async () => {
  const card = { text: `Please fix ${git}`, links: [git] }
  chat('chosen')
  sent('chosen')
  chosenChat('chosen')
  thread = [asked, answer(card.text)]
  expect(await route(card)).toMatchObject({ target: 'chosen', sendFirst: true })
  chat('work-chat', { task: 'https://git.example.com/acme/old-api/-/merge_requests/4512' })
  const got = await route(card)
  expect(got).toMatchObject({ target: 'chosen', auto: false, askFirst: true })
  expect(got.sendFirst).toBeUndefined()
  expect(got.alternatives[0]?.sessionId).toBe('work-chat')
})

it.each([
  ['an MR named only in the thread', 'Yes, roll it back', '!4512 is ready too'],
  ['a branch named only in the thread', 'Yes, roll it back', 'fix/roll-back is ready too'],
  ['an MR of one work and a task of another in the answer', 'Merge !4512 and close DEV-321', ''],
  ['an MR in the answer, another in the thread', 'Please fix !4512', '!4600 is ready too'],
  ['an MR in the answer, a task in the thread', 'Please fix !4512', 'DEV-321 is ready too']
])('%s: the closed asker keeps the answer', async (_why, text, later) => {
  chat('asker')
  chat('mr-chat', { project: 'integration', task: '!4512 fix/roll-back' })
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  close('asker')
  sent('asker')
  // An open question gives the task a project, and its chat then takes any answer that names it.
  asks('task-chat', 'slack:D0ANN0001:1790000000.000001')
  c.db.exec("UPDATE waitings SET project = 'integration'")
  thread = [asked, answer(text), ...(later ? [{ ...after, text: later }] : [])]
  for (const mark of [false, true]) {
    const got = (await deps.route!({ ...reply, text }, { mark }))!
    expect(got).toMatchObject({ target: 'asker', reopen: true, auto: false })
  }
})

it('the answer names a task and links an MR of another work: the closed asker keeps it', async () => {
  chat('asker')
  chat('task-chat', { project: 'integration', task: 'DEV-321' })
  close('asker')
  sent('asker')
  asks('task-chat', 'slack:D0ANN0001:1790000000.000001')
  c.db.exec("UPDATE waitings SET project = 'integration'")
  const text = 'DEV-321 is done'
  thread = [asked, answer(text)]
  const links = ['https://git.example.com/acme/app/-/merge_requests/4512']
  expect(await route({ text, links })).toMatchObject({ target: 'asker', reopen: true })
})

it('an HQ chat that seems to go on with the thread’s work is only a choice beside the closed asker', async () => {
  chat('asker', { room: '_all', role: 'lead' })
  chat('next', { room: '_all', role: 'lead' })
  close('asker')
  sent('asker')
  vi.spyOn(runtime.pulseRouter(), 'guessedLead').mockReturnValue('next')
  for (const mark of [false, true]) {
    const got = (await deps.route!(reply, { mark }))!
    expect(got).toMatchObject({ target: 'asker', reopen: true, auto: false })
    expect(got.alternatives[0]?.sessionId).toBe('next')
    expect(await sendable({ ...reply, route: got })).toBe(true)
  }
})

const closedAsker = (): void => {
  chat('asker')
  close('asker')
  sent('asker')
}

it.each([false, true])(
  'the owner’s own choice for the thread stays above a closed asker (marked: %s)',
  async (mark) => {
    closedAsker()
    chat('chosen')
    chat('task-chat', { project: 'integration', task: 'DEV-321' })
    chosenChat('chosen')
    for (const text of [reply.text, 'DEV-321 is done']) {
      const got = (await deps.route!({ ...reply, text }, { mark }))!
      expect(got.target).toBe('chosen')
      expect(got.reopen).toBeUndefined()
    }
  }
)

/** On the card as an address the owner sends to himself, now and after a restart. */
async function heldFor(id: string): Promise<void> {
  const got = await route()
  expect(got).toMatchObject({ target: id, auto: false, exact: true })
  expect([got.sendFirst, got.reopen]).toEqual([undefined, undefined])
  expect(await sendable({ ...reply, route: got })).toBe(true)
}

it('a marked card keeps the chat the owner chose for the thread', async () => {
  closedAsker()
  chat('chosen')
  chosenChat('chosen')
  await heldFor('chosen')
  chat('chosen-2')
  handedTo('chosen', 'chosen-2')
  close('chosen')
  await heldFor('chosen-2')
})

it.each(['HQ', 'support'])(
  'a marked card keeps the HQ chat the owner chose for the thread (the place’s rule: %s)',
  async (place) => {
    rule(place)
    closedAsker()
    chat('chosen', { room: '_all', role: 'lead' })
    chosenChat('chosen')
    await heldFor('chosen')
  }
)

it.each([false, true])(
  'a chosen chat that is closed or of another room is no address beside a closed asker (marked: %s)',
  async (mark) => {
    closedAsker()
    chat('chosen')
    close('chosen')
    chosenChat('chosen')
    expect((await deps.route!(reply, { mark }))!.target).toBe('new')
    c.db.exec(
      "UPDATE sessions SET state = 'working', workspace = 'personal' WHERE session_id = 'chosen'"
    )
    expect((await deps.route!(reply, { mark }))!.target).toBe('new')
  }
)

it('the owner chose who asked, and it has closed: the marked card offers to reopen it', async () => {
  closedAsker()
  chosenChat('asker')
  expect(await route()).toMatchObject({ target: 'asker', reopen: true, auto: false })
})

it('a closed one-off chat of other work is not offered: that work keeps the answer', async () => {
  chat('parent', { role: 'lead' })
  chat('one-off', { role: null })
  c.db.exec(
    "INSERT INTO chat_links(session_id,parent_session_id,via,at) VALUES ('one-off','parent','launch',1)"
  )
  sent('one-off')
  c.db.exec("UPDATE router_bindings SET task = 'parent'")
  close('one-off')
  close('parent')
  const got = await route()
  expect(got.reopen).toBeUndefined()
  expect(got.target).toBe('new')
})

it('the poll keeps the chat to reopen on the card and starts no other', async () => {
  chat('asker')
  close('asker')
  sent('asker')
  const card: HqIntake = { ...reply, route: await route() }
  const kept = withNoChat(card, { gone: () => true, hqRepoId: () => null })
  expect(kept.route?.target).toBe('asker')
  expect(kept.noChat).toBeUndefined()
})
