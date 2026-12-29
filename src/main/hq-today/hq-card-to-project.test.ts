import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  add,
  actionOf,
  call,
  chosenOf,
  close,
  comment,
  commands,
  db,
  dir,
  oge,
  open,
  repo,
  send,
  shown,
  tabs
} from './oge-actions.test-fixture'
import type { HqProjectSelection } from '../../shared/hq-send-to-project'
import { hqIntakeBellItem, readHqIntake } from '../../shared/hq-slack-intake'
import { HQ_EARLIER_COPY } from '../../shared/hq-card-from-thread'
import { hqThreadMessageIds } from '../../shared/hq-dm-burst-parts'
import type { PulseInboxItem } from '../../shared/pulse-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { HQ_CARD_TO_PROJECT_METHODS } from '../runtime/rpc/methods/hq-card-to-project'
import { provideHqCardToProject } from './hq-card-to-project-registry'
import { capture } from './hq-legacy-route-host.test-fixture'
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'

const slack = vi.hoisted(() => ({
  thread: null as null | { ts?: string; user: string | null; text: string; bot: boolean }[],
  reads: 0
}))
vi.mock('../slack/slack-reader', () => ({
  withSlackReader: async (run: (token: string, owner: string) => unknown) => {
    slack.reads += 1
    if (!slack.thread) {
      throw new Error('Slack is not reachable')
    }
    return run('token', 'OWNER')
  }
}))
vi.mock('../slack/slack-ledger-api', () => ({
  createSlackLedgerApi: () => ({ thread: async () => slack.thread })
}))
vi.mock('../hq-project-pages/hq-project-pages', () => ({
  listHqProjectPages: async () => [
    { repoId: 'repo', slug: 'exporter' },
    { repoId: 'repo', slug: 'store' }
  ]
}))

const TREE = 'repo::/repo'
const ROOT = '1700000000.000100'
const phoneCaller: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone' }
type Over = Partial<HqProjectSelection>

const mac = (item: PulseInboxItem, over: Over = {}, slug = 'exporter') =>
  call('hqIntake:sendToProject', slug, { ...chosenOf(item), ...over })
const rpc = async (method: string, params: unknown, caller: RpcCallerIdentity = phoneCaller) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pulse commands are all these handlers read of the runtime.
  const runtime = Object.assign(Object.create(commands), {
    parts: { host: { getRuntimeId: () => 'runtime-test' }, browser: noClientBrowserPages }
  }) as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: HQ_CARD_TO_PROJECT_METHODS })
  const response = await dispatcher.dispatch(
    { id: '1', authToken: '', method, params },
    {
      caller,
      clientKind: 'mobile',
      pairedThroughComputer: false,
      pressedPhone: { deviceId: 'phone', pairedAt: 1, stillPaired: () => true }
    }
  )
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}
const phone = (item: PulseInboxItem, over: Over = {}, slug = 'exporter') =>
  rpc('hq.sendCardToProject', { slug, ...chosenOf(item), ...over })
const states = (item: PulseInboxItem, slugs = ['exporter']) =>
  call('hqIntake:projectLeadStates', slugs, chosenOf(item))
/** The card's own messages as Slack gives them in its thread. */
const ownLines = (item: PulseInboxItem, text = 'message 1') =>
  hqThreadMessageIds(readHqIntake(item.refId)!).map((ts) => ({ ts, user: null, text, bot: true }))
const itemOf = (id: string) => db.getInboxItem(id)!
const session = (sessionId: string, project = 'exporter') =>
  db.noteSessions([
    {
      sessionId,
      address: null,
      agent: 'claude',
      worktreeId: TREE,
      workspace: 'work',
      project,
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      state: 'waiting',
      at: Date.now()
    }
  ])
const lead = (sessionId: string, known = true) => {
  commands.pulseChats().setRole({ sessionId, role: 'lead', at: 1 })
  if (known) {
    session(sessionId)
  }
  tabs[TREE] = [
    ...(tabs[TREE] ?? []),
    { id: `tab-${sessionId}`, contentType: 'agent-session', entityId: sessionId }
  ]
}
/** Only the timers: the handlers' own promises run as they are. */
const holdTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
const gate = () => {
  let release!: () => void
  capture.launchGate = new Promise((resolve) => (release = resolve))
  return release
}

beforeEach(() => {
  slack.thread = null
  slack.reads = 0
  tabs[TREE] = []
  capture.worktree = TREE
  capture.checkpoint = (phase) => {
    if (phase === 'launch') {
      commands.pulseChats().setRole({ sessionId: 'new', role: 'lead', at: 1 })
    }
  }
})
afterEach(() => {
  vi.useRealTimers()
  provideHqCardToProject(null)
})

it('the lead gets the whole thread, the folded line from outside it and the note', async () => {
  lead('lead-1')
  slack.thread = [
    { user: 'OWNER', text: 'can the export run nightly?', bot: false },
    { user: null, text: 'task made https://acme.test/t/1', bot: true }
  ]
  await oge([add(1, { threadTs: ROOT }), add(2)])
  const fold = await shown()
  slack.thread.push(...ownLines(fold))
  await mac(fold, { note: 'start today' })
  const [prompt] = capture.committed
  for (const words of [
    'You: can the export run nightly?',
    'Bot: task made',
    'message 2',
    'note: start today'
  ]) {
    expect(prompt).toContain(words)
  }
  expect(prompt).toContain('The thread, oldest first')
  expect(slack.reads).toBe(1)
})

it('without Slack the card goes with its own words, and edited words go instead of the thread', async () => {
  lead('lead-1')
  await mac(itemOf(add(1, { threadTs: ROOT })))
  expect(capture.committed[0]).toContain('message 1')
  slack.thread = [{ user: 'OWNER', text: 'said in Slack', bot: false }]
  await mac(itemOf(add(2, { threadTs: ROOT })), { text: 'only this' })
  expect(capture.committed[1]).toContain('only this')
  expect(capture.committed[1]).not.toContain('said in Slack')
})

it('the pressed message reaches the lead whole when the thread is cut', async () => {
  lead('lead-1')
  const long = `${'word '.repeat(300)}and the last word`
  const item = itemOf(add(1, { threadTs: ROOT, text: long }))
  slack.thread = [{ user: 'OWNER', text: 'the root', bot: false }, ...ownLines(item, long)]
  await mac(item)
  expect(capture.committed[0]).toContain('You: the root')
  expect(capture.committed[0]).toContain('and the last word')
})

it('a thread read without the pressed message does not stand in for its words', async () => {
  lead('lead-1')
  slack.thread = [{ user: 'OWNER', text: 'only the root', bot: false }]
  await mac(itemOf(add(1, { threadTs: ROOT })))
  expect(capture.committed[0]).toContain('message 1')
  expect(capture.committed[0]).not.toContain('only the root')
})

it.each([1, 2])(
  'a message corrected in Slack goes as it reads now, on a card of %i',
  async (size) => {
    lead('lead-1')
    const task = 'Ann - ship the old price'
    const old = `Action items:\n- ${task}`
    const ids = [add(1, { threadTs: ROOT, text: old, ownerTasks: [task] })]
    if (size === 2) {
      ids.push(add(2))
      await oge(ids)
    }
    const item = size === 2 ? await shown() : itemOf(ids[0])
    slack.thread = ownLines(item, 'Action items:\n- Ann - wait for Bob')
    await mac(item)
    const [prompt] = capture.committed
    expect(prompt).toContain('Ann - wait for Bob')
    expect(prompt).not.toContain('old price')
    expect(prompt.includes('message 2')).toBe(size === 2)
  }
)

it('words the thread read did not bring back still reach the lead', async () => {
  lead('lead-1')
  const wordless = itemOf(add(1, { threadTs: ROOT }))
  slack.thread = [{ user: 'OWNER', text: 'the root', bot: false }, ...ownLines(wordless, '')]
  await mac(wordless)
  expect(capture.committed[0]).toContain('You: the root')
  expect(capture.committed[0]).toContain('message 1')

  const part = { at: 2, dmSeenAt: 2, links: [], files: [], permalink: null }
  const burst = itemOf(
    add(3, {
      threadTs: ROOT,
      text: 'fix the price\nand the title',
      more: ['1800000004.000100'],
      dmParts: [
        { ...part, ts: '1800000003.000100', length: 13 },
        { ...part, ts: '1800000004.000100', length: 13, threadTs: null }
      ]
    })
  )
  slack.thread = ownLines(burst, 'fix the discount')
  await mac(burst)
  expect(capture.committed[1]).toContain('fix the discount')
  expect(capture.committed[1]).toContain('and the title')
  expect(capture.committed[1]).not.toContain('fix the price')
})

it('a new HQ chat gets the message as Slack has it now, or the words the owner sent', async () => {
  Object.assign(repo, { path: dir })
  const task = 'Ann - ship the export'
  const text = `Action items:\n- ${task}`
  const start = async (n: number, over: object) => {
    const item = itemOf(add(n, { threadTs: ROOT, text, ownerTasks: [task] }))
    slack.thread = ownLines(item, 'Action items:\n- Ann - wait for Bob')
    const chosen = { ...chosenOf(item), ...over }
    expect(await call('hqIntake:prepareStart', TREE, 'from the page', chosen)).toMatchObject({
      sessionId: 'new'
    })
    return capture.committed.at(-1)!
  }
  const fresh = await start(1, {})
  expect(fresh).toContain('wait for Bob')
  expect(fresh).not.toContain('ship the export')
  const edited = await start(2, { text: `${text} (cancelled)` })
  expect(edited.match(/ship the export.*/g)).toEqual(['ship the export (cancelled)'])
})

it('links and tasks go as Slack has them now, a cancelled task only with its cancellation', async () => {
  lead('lead-1')
  const task = 'Ann - ship the export'
  const text = `Action items:\n- ${task}\nhttps://acme.test/t/1`
  const item = itemOf(
    add(1, { threadTs: ROOT, text, ownerTasks: [task], links: ['https://acme.test/t/1'] })
  )
  slack.thread = ownLines(item, `Action items:\n- ${task} (cancelled)\nhttps://acme.test/t/2`)
  await mac(item)
  const [prompt] = capture.committed
  expect(prompt.match(/ship the export.*/g)).toEqual(['ship the export (cancelled)'])
  expect(prompt).toContain('https://acme.test/t/2')
  expect(prompt).not.toContain('https://acme.test/t/1')
})

it('an old card with no bounds between its messages goes as an earlier copy under the fresh words', async () => {
  lead('lead-1')
  const item = itemOf(
    add(1, { threadTs: ROOT, text: 'fix the price\nby voice', more: ['1800000002.000100'] })
  )
  const [first, second] = ownLines(item, 'fix the discount')
  slack.thread = [first, { ...second, text: '' }]
  await mac(item)
  const [prompt] = capture.committed
  const at = ['fix the discount', HQ_EARLIER_COPY, 'fix the price\nby voice'].map((words) =>
    prompt.indexOf(words)
  )
  expect(at).not.toContain(-1)
  expect(at).toEqual(at.toSorted((a, b) => a - b))
})

it('tasks of a summary Slack gave no words for go from the saved card, past its cut too', async () => {
  lead('lead-1')
  const task = 'Ann - ship the export'
  const item = itemOf(add(1, { threadTs: ROOT, text: 'x'.repeat(4000), ownerTasks: [task] }))
  slack.thread = [{ user: 'OWNER', text: 'the root', bot: false }, ...ownLines(item, '')]
  await mac(item)
  expect(capture.committed[0]).toContain('You: the root')
  expect(capture.committed[0]).toContain(task)
})

it('words added while the card is on its way are not claimed as sent', async () => {
  const release = gate()
  const item = itemOf(add(1))
  const first = mac(item)
  const second = mac(item, { note: 'today please' })
  release()
  expect(await first).not.toHaveProperty('notice')
  expect(await second).toMatchObject({
    state: 'sent',
    notice: expect.stringContaining('did not go')
  })
  expect(capture.sessions).toEqual(['new'])
})

/** As a poll folds the next message of a thread into a card already up. */
const grow = (id: string, n: number, text = `message ${n}`, files: string[] = []) => {
  const card = readHqIntake(itemOf(id).refId)!
  const next = hqIntakeBellItem({
    ...card,
    text: `${card.text}\n${text}`,
    files: [...card.files, ...files],
    more: [...(card.more ?? []), `${1_800_000_000 + n}.000100`]
  })
  commands.pulseSetInboxCard(id, {
    title: next.title,
    body: next.body ?? null,
    refId: next.refId ?? null
  })
}
const growOnce = (phase: string, run: () => void) => {
  const before = capture.checkpoint
  capture.checkpoint = (now) => {
    before(now)
    if (now === phase) {
      capture.checkpoint = before
      run()
    }
  }
}
const channelCard = (n: number) =>
  add(n, { channel: 'C1', venue: 'channel', directRequest: undefined })

/** The one open card, whole, whatever its chat has already got of it. */
const expectWhole = (id: string, text: string, files: string[] = []) => {
  expect(open()).toEqual([id])
  expect(readHqIntake(itemOf(id).refId)).toMatchObject({ text, files })
}

it('a card its chat got whole closes, from the project send and from the window', async () => {
  lead('lead-1')
  const id = channelCard(1)
  expect(await mac(itemOf(id))).toMatchObject({ state: 'sent' })
  const other = channelCard(2)
  await send(itemOf(other))
  await close(itemOf(other), 'sent', 'c1')
  expect([actionOf(id), actionOf(other)]).toEqual(['sent', 'sent'])
})

it.each([
  ['a line', 'message 2', []],
  ['a file without words', '', ['totals.csv']]
])('%s that joins the card while its chat takes it keeps it open whole', async (_, text, files) => {
  lead('lead-1')
  const id = channelCard(1)
  growOnce('committed', () => grow(id, 2, text, files))
  expect(await mac(itemOf(id))).toMatchObject({ state: 'partial', sessionId: 'lead-1' })
  expectWhole(id, `message 1\n${text}`, files)
  expect(await mac(itemOf(id))).toMatchObject({ state: 'sent' })
  expect(capture.committed).toHaveLength(2)
  expect(open()).toEqual([])
})

it.each([
  ['channel', channelCard],
  ['direct', (n: number) => add(n)]
])('a %s message edited while its chat takes the card stays open as edited', async (_, card) => {
  lead('lead-1')
  const id = card(1)
  await call('hqIntake:later', id, null, '')
  const notes = () => db.listWaitings({ status: 'open' })
  expect(notes()).toHaveLength(1)
  growOnce('committed', () => {
    const next = hqIntakeBellItem({ ...readHqIntake(itemOf(id).refId)!, text: 'not today' })
    commands.pulseSetInboxCard(id, {
      title: next.title,
      body: next.body ?? null,
      refId: next.refId ?? null
    })
  })
  expect(await mac(itemOf(id))).toMatchObject({ state: 'partial' })
  expectWhole(id, 'not today')
  expect(notes()).toHaveLength(1)
  expect(await mac(itemOf(id))).toMatchObject({ state: 'sent' })
  expect(capture.committed[1]).toContain('not today')
  expect(open()).toEqual([])
  expect(notes()).toEqual([])
})

it('replies that join the card stay on it, also one its lead read in the thread', async () => {
  lead('lead-1')
  slack.thread = [1, 2].map((n) => ({
    ts: `${1_800_000_000 + n}.000100`,
    user: null,
    text: `message ${n}`,
    bot: true
  }))
  const id = add(1, { channel: 'C1', venue: 'channel', directRequest: undefined, threadTs: ROOT })
  growOnce('committed', () => {
    grow(id, 2)
    grow(id, 3)
  })
  expect(await mac(itemOf(id))).toMatchObject({ state: 'partial' })
  expectWhole(id, 'message 1\nmessage 2\nmessage 3')
})

it('a line that joins the card after the ordinary Send keeps it open when the window closes it', async () => {
  const id = channelCard(1)
  const item = itemOf(id)
  await send(item)
  grow(id, 2)
  await close(item, 'sent', 'c1')
  expectWhole(id, 'message 1\nmessage 2')
})

it('a line that joined while the send waited keeps the card open once the chat has it', async () => {
  lead('lead-1')
  capture.sent = null
  capture.settlement = 'pending'
  const id = channelCard(1)
  const item = itemOf(id)
  growOnce('committed', () => grow(id, 2))
  expect(await mac(item)).toMatchObject({ state: 'waiting' })
  capture.settlement = 'accepted'
  expect(await mac(item, { check: true })).toMatchObject({ state: 'partial', sessionId: 'lead-1' })
  expectWhole(id, 'message 1\nmessage 2')
})

it('a line that joins one card of a pile while the pile is sent keeps that card open', async () => {
  lead('lead-1')
  const [first, second] = [channelCard(1), channelCard(2)]
  await oge([first, second])
  const pile = await shown()
  growOnce('committed', () => grow(second, 3))
  await mac(pile)
  expect(actionOf(first)).toBe('sent')
  expectWhole(second, 'message 2\nmessage 3')
})

it('a ledger card with replies is sent though its lead had the root and the newest one', async () => {
  lead('lead-1')
  const [root, last] = ['1800000001.000100', '1800000009.000100']
  const over = {
    channel: 'C1',
    venue: 'channel' as const,
    directRequest: undefined,
    conversationId: 'talk',
    threadTs: root
  }
  commands.pulseRouter().recordSend(`slack:C1:${root}`, 'lead-1', 1)
  commands.pulseRouter().recordSend(`slack:C1:${last}`, 'lead-1', 2)
  await mac(itemOf(add(1, { ...over, lastTs: root })))
  expect(capture.committed).toEqual([])
  const next = add(1, { ...over, lastTs: last, text: 'Bob: between\nAnn: the reply' })
  expect(await mac(itemOf(next))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.committed[0]).toContain('Bob: between')
})

it('a note added while the card waits in the chat is not claimed as sent, then or once it lands', async () => {
  lead('lead-1')
  capture.sent = null
  capture.settlement = 'pending'
  const item = itemOf(add(1, { venue: 'channel', directRequest: undefined }))
  const notice = expect.stringContaining('did not go')
  expect(await mac(item, { note: 'first' })).not.toHaveProperty('notice')
  expect(await mac(item, { note: 'first' })).not.toHaveProperty('notice')
  expect(await phone(item, { note: 'second' })).toMatchObject({ state: 'waiting', notice })
  capture.settlement = 'accepted'
  expect(await mac(item, { note: 'second' })).toMatchObject({ state: 'sent', notice })
  expect(await mac(item, { note: 'second' })).toMatchObject({ state: 'sent', notice })
  expect(await mac(item, { note: 'first' })).not.toHaveProperty('notice')
  expect(capture.committed).toHaveLength(1)
})

it('a second lead opened meanwhile does not hide the chat that has the card', async () => {
  lead('lead-1')
  capture.sent = null
  capture.settlement = 'pending'
  const item = itemOf(add(1, { venue: 'channel', directRequest: undefined }))
  await mac(item)
  lead('lead-2')
  expect(await mac(item)).toMatchObject({ state: 'waiting', waitingFor: 'lead-1' })
  capture.settlement = 'accepted'
  expect(await phone(item, {}, 'nowhere')).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.committed).toHaveLength(1)
})

it('a card already waiting in a chat of another project is answered with that project', async () => {
  session('chat-x', 'store')
  capture.sent = null
  capture.settlement = 'pending'
  const item = itemOf(add(1, { venue: 'channel', directRequest: undefined }))
  await send(item, 'chat-x')
  const logged = vi.spyOn(commands.pulseRouter(), 'logProjectChoice')
  lead('lead-1')
  expect(await mac(item)).toMatchObject({ state: 'waiting', project: 'store' })
  capture.settlement = 'accepted'
  expect(await mac(item)).toMatchObject({ project: 'store', sessionId: 'chat-x' })
  expect(logged).not.toHaveBeenCalled()
})

it('a check whose card fails to close at once still says the chat has it', async () => {
  lead('lead-1')
  capture.sent = null
  capture.settlement = 'pending'
  const item = itemOf(add(1))
  await mac(item)
  capture.settlement = 'accepted'
  const closing = vi.spyOn(db.intake, 'finishDirectSend').mockImplementation(() => {
    throw new Error('database is busy')
  })
  expect(await mac(item, { check: true })).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(open()).toEqual([])
  closing.mockRestore()
})

it('a press that meets a running check still sends', async () => {
  lead('lead-1')
  const item = itemOf(add(1))
  const [check, press] = await Promise.all([mac(item, { check: true }), mac(item)])
  expect(check).toMatchObject({ state: 'refused', reason: 'no-record' })
  expect(press).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.sessions).toEqual(['lead-1'])
})

it('a check after another device settled the send and closed the card names the chat', async () => {
  lead('lead-1')
  capture.sent = null
  capture.settlement = 'pending'
  const item = itemOf(add(1, { venue: 'channel', directRequest: undefined }))
  expect(await phone(item)).toMatchObject({ state: 'waiting', waitingFor: 'lead-1' })
  capture.settlement = 'accepted'
  await send(item, 'lead-1', { check: true })
  await close(item, 'sent', 'lead-1')
  expect(open()).toEqual([])
  expect(await phone(item, { check: true })).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.sessions).toEqual(['lead-1'])
})

it('the Mac and the phone at once open one chat, send once and get one answer', async () => {
  const item = itemOf(add(1))
  const [one, two] = await Promise.all([mac(item), phone(item, {}, 'store')])
  expect(one).toMatchObject({ state: 'sent', project: 'exporter', sessionId: 'new', started: true })
  expect(two).toEqual(one)
  expect(capture.launched).toHaveLength(1)
  expect(capture.sessions).toEqual(['new'])
})

it('a press repeated after the link was lost gets the first answer and sends nothing', async () => {
  lead('lead-1')
  const item = itemOf(add(1))
  const first = await phone(item)
  expect(first).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(await phone(item)).toEqual(first)
  expect(await mac(item, { check: true })).toEqual(first)
  expect(capture.sessions).toEqual(['lead-1'])
})

it('a lead that opens slowly is waited for, not refused, and a check brings the outcome', async () => {
  const release = gate()
  holdTimers()
  const id = add(1)
  const answer = phone(itemOf(id))
  await vi.advanceTimersByTimeAsync(12_000)
  expect(await answer).toMatchObject({ state: 'waiting', project: 'exporter' })
  const again = mac(itemOf(id))
  const check = phone(itemOf(id), { check: true })
  release()
  await vi.advanceTimersByTimeAsync(1)
  expect(await check).toMatchObject({ state: 'sent', sessionId: 'new' })
  expect(await again).toEqual(await check)
  expect(capture.launched).toHaveLength(1)
  expect(capture.sessions).toEqual(['new'])
  expect(actionOf(id)).toBe('sent')
})

it('a launch that failed in the background says why on a check, and the next press sends', async () => {
  const release = gate()
  capture.launchFails = true
  holdTimers()
  const item = itemOf(add(1))
  const answer = phone(item)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(await answer).toMatchObject({ state: 'waiting' })
  release()
  await vi.advanceTimersByTimeAsync(1)
  expect(await phone(item, { check: true })).toMatchObject({ state: 'refused', reason: 'launch' })
  expect(capture.launched).toHaveLength(1)
  capture.launchFails = false
  expect(await phone(item)).toMatchObject({ state: 'sent', sessionId: 'new' })
  expect(capture.sessions).toEqual(['new'])
})

it('a check of a card with no send on record sends nothing', async () => {
  lead('lead-1')
  const id = add(1)
  expect(await phone(itemOf(id), { check: true })).toMatchObject({
    state: 'refused',
    reason: 'no-record'
  })
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

it('a lead whose tab is still opening is asked again until it is there', async () => {
  lead('lead-1', false)
  holdTimers()
  const item = itemOf(add(1))
  expect(await states(item)).toEqual([{ slug: 'exporter', state: 'opening' }])
  const answer = mac(item)
  await vi.advanceTimersByTimeAsync(3000)
  expect(capture.committed).toEqual([])
  session('lead-1')
  await vi.advanceTimersByTimeAsync(2000)
  expect(await answer).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.launched).toEqual([])
})

it('a card that did not close after its chat took it is «partial», and the next press only closes it', async () => {
  lead('lead-1')
  const id = add(1, { venue: 'channel', directRequest: undefined })
  const closing = vi.spyOn(commands, 'pulseMarkInboxDone').mockImplementation(() => {
    throw new Error('database is busy')
  })
  expect(await mac(itemOf(id))).toMatchObject({
    state: 'partial',
    sessionId: 'lead-1',
    note: expect.stringContaining('stays open')
  })
  expect(open()).toEqual([id])
  closing.mockRestore()
  expect(await mac(itemOf(id))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.sessions).toEqual(['lead-1'])
  expect(open()).toEqual([])
})

it('a folded line that did not close is not sent again when it is pressed on its own', async () => {
  lead('lead-1')
  const [first, second] = [1, 2].map((n) => add(n, { venue: 'channel', directRequest: undefined }))
  await oge([first, second])
  const markDone = commands.pulseMarkInboxDone.bind(commands)
  const closing = vi.spyOn(commands, 'pulseMarkInboxDone').mockImplementation((id, action) => {
    if (id === second) {
      throw new Error('database is busy')
    }
    return markDone(id, action)
  })
  const fold = await shown()
  expect(await mac(fold)).toMatchObject({ state: 'partial', sessionId: 'lead-1' })
  expect(await phone(fold)).toMatchObject({ state: 'partial', sessionId: 'lead-1' })
  expect(open()).toEqual([second])
  closing.mockRestore()
  expect(await mac(itemOf(second))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(await phone(fold, { check: true })).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
  expect(capture.sessions).toEqual(['lead-1'])
  expect(open()).toEqual([])
})

it('the owner reaches a lead outside Auto mode', async () => {
  capture.mode = 'plan'
  lead('lead-1')
  expect(await phone(itemOf(add(1)))).toMatchObject({ state: 'sent', sessionId: 'lead-1' })
})

it('between two open leads the owner is asked: the refusal and the hint list both', async () => {
  lead('lead-1')
  lead('lead-2')
  const id = add(1)
  const refusal = {
    reason: 'several-leads',
    leads: [
      { sessionId: 'lead-1', name: 'Lead · lead-1' },
      { sessionId: 'lead-2', name: 'Lead · lead-2' }
    ]
  }
  expect(await states(itemOf(id))).toMatchObject([{ state: 'blocked', ...refusal }])
  expect(await mac(itemOf(id))).toMatchObject({ state: 'refused', ...refusal })
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

const twoLeads = [
  { sessionId: 'lead-1', name: 'Lead · lead-1' },
  { sessionId: 'lead-2', name: 'Lead · lead-2' }
]

it('the lead the owner picked gets the card with the note, and the card closes', async () => {
  lead('lead-1')
  lead('lead-2')
  const id = add(1)
  expect(await mac(itemOf(id))).toMatchObject({ project: 'exporter', leads: twoLeads })
  expect(await mac(itemOf(id), { lead: 'lead-2', note: 'today please' })).toEqual({
    state: 'sent',
    project: 'exporter',
    sessionId: 'lead-2',
    started: false
  })
  expect(capture.sessions).toEqual(['lead-2'])
  expect(capture.committed[0]).toContain('message 1')
  expect(capture.committed[0]).toContain('today please')
  expect(open()).toEqual([])
})

it.each(['another project', 'a closed tab', 'a chat that never led it'])(
  'a picked chat that does not lead the project now gets nothing: %s',
  async (how) => {
    lead('lead-1')
    lead('lead-2')
    lead('lead-3')
    session('chat-x')
    const id = add(1)
    await mac(itemOf(id))
    if (how === 'another project') {
      session('lead-3', 'store')
    } else {
      tabs[TREE] = tabs[TREE]!.filter(({ entityId }) => entityId !== 'lead-3')
    }
    const picked = how === 'a chat that never led it' ? 'chat-x' : 'lead-3'
    expect(await mac(itemOf(id), { lead: picked })).toMatchObject({
      state: 'refused',
      reason: 'not-lead',
      project: 'exporter',
      leads: twoLeads
    })
    expect(capture.committed).toEqual([])
    expect(capture.launched).toEqual([])
    expect(open()).toEqual([id])
  }
)

it('a picked lead that moved on is not replaced by the only one left', async () => {
  lead('lead-1')
  lead('lead-2')
  session('lead-2', 'store')
  const id = add(1)
  expect(await mac(itemOf(id), { lead: 'lead-2' })).toMatchObject({
    reason: 'not-lead',
    leads: [twoLeads[0]]
  })
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

it('a picked lead that moves on while the card is being sent gets nothing', async () => {
  lead('lead-1')
  lead('lead-2')
  const id = add(1)
  capture.checkpoint = (phase) => {
    if (phase === 'beforeRun') {
      session('lead-2', 'store')
    }
  }
  expect(await mac(itemOf(id), { lead: 'lead-2' })).toMatchObject({ reason: 'not-lead' })
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

it('a picked lead that hands over mid-send is not replaced by its successor', async () => {
  lead('lead-1')
  lead('lead-2')
  const id = add(1)
  const router = commands.pulseRouter()
  const live = router.liveChat.bind(router)
  let handedOver = false
  vi.spyOn(router, 'liveChat').mockImplementation((chat) =>
    handedOver && chat === 'lead-2' ? 'lead-1' : live(chat)
  )
  const routers = vi.spyOn(commands, 'pulseRouter').mockReturnValue(router)
  capture.checkpoint = (phase) => {
    handedOver ||= phase === 'beforeRun'
  }
  expect(await mac(itemOf(id), { lead: 'lead-2', note: 'only you' })).toMatchObject({
    reason: 'not-lead',
    leads: [twoLeads[0]]
  })
  routers.mockRestore()
  expect(capture.committed).toEqual([])
  expect(open()).toEqual([id])
})

it('leads found by a press on one project are named as its own to a press on another', async () => {
  lead('lead-1')
  lead('lead-2')
  const item = itemOf(add(1))
  const [one, two] = await Promise.all([mac(item), phone(item, {}, 'store')])
  expect(one).toMatchObject({ reason: 'several-leads', project: 'exporter', leads: twoLeads })
  expect(two).toEqual(one)
})

it('the hint gives the reason the send would, and opens nothing', async () => {
  const item = itemOf(add(1))
  expect(
    await rpc('hq.projectLeadStates', { slugs: ['exporter', 'exporter'], ...chosenOf(item) })
  ).toEqual([{ slug: 'exporter', state: 'new' }])
  const reason = async (id: string, slug = 'exporter') => {
    const [hint] = Object.values(Object(await states(itemOf(id), [slug])))
    const sent = await mac(itemOf(id), {}, slug)
    expect(hint).toMatchObject({ state: 'blocked', error: Object(sent).error })
    return Object(sent).reason
  }
  expect(await reason(item.id, 'nowhere')).toBe('no-project')
  expect(await reason(add(2, { threadTs: '1500000000.000100' }))).toBe('other-room')
  expect(await reason(comment(3, 'gitlab'))).toBe('unsupported')
  expect(await reason(add(4, { channel: 'gmail', ts: 'mail:4' }))).toBe('unsupported')
  repo.connectionId = 'ssh-1'
  expect(await reason(item.id)).toBe('remote')
  expect(capture.launched).toEqual([])
  expect(capture.committed).toEqual([])
})

it.each<RpcCallerIdentity>([
  { kind: 'local-cli' },
  { kind: 'paired-device', deviceId: 'phone', agent: true }
])('an agent cannot press for the owner: %o', async (caller) => {
  lead('lead-1')
  const chosen = chosenOf(itemOf(add(1)))
  await expect(
    rpc('hq.sendCardToProject', { slug: 'exporter', ...chosen }, caller)
  ).rejects.toThrow('Only the owner')
  await expect(
    rpc('hq.projectLeadStates', { slugs: ['exporter'], ...chosen }, caller)
  ).rejects.toThrow('Only the owner')
  expect(capture.committed).toEqual([])
})

it('says so while HQ+ is still starting', async () => {
  const item = itemOf(add(1))
  expect(readHqIntake(item.refId)).not.toBeNull()
  provideHqCardToProject(null)
  await expect(phone(item)).rejects.toThrow('nothing was sent')
})
