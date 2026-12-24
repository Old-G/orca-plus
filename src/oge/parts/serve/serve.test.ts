import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import { worksPart } from '../works/part'
import { MINUTE, WorksFixture } from '../works/works-fixture'
import { chatKey, serveSecret } from './chat-key'
import { createWorkServer, startServing } from './mcp-server'
import { verifyServe } from './verify-serve'
import { answerWork, openToRead } from './work-answer'
import type { WorkContext } from './work-context'
import { startNote, tokensAtMost } from './work-note'

const PLAN = `# Demo work

Lead chat: chat/lead-demo (11111111)

Goal: every order ships in a day

| # | Task | Chat | Status |
|---|---|---|---|
| A1 | First | x | DONE |
| A2 | Second | y | in work |
| B1 | Third | z | in work |

## Decisions
- 2026-12-22 10:00 the oldest
- 24.12 03:20 the newest
- 23.12 09:00 the middle
- older ones are in decisions.md
`

let dir: string
let live: WorksFixture
let store: OgeStore

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'oge-serve-'))
  mkdirSync(join(dir, 'runs'))
  live = new WorksFixture(join(dir, 'pulse.db'))
  store = new OgeStore(join(dir, 'oge.db'), [worksPart])
})
afterEach(() => {
  live.db.close()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The work `W1` led from the room above, with a chat in each of `rooms`. */
async function workIn(rooms: readonly string[]): Promise<void> {
  const path = join(dir, 'runs', '2026-12-22-demo.md')
  writeFileSync(path, PLAN)
  const place = (chat: string, room: string): void => {
    live.db.prepare('UPDATE sessions SET workspace = ? WHERE session_id = ?').run(room, chat)
  }
  live.chat('lead1', { role: 'lead', address: 'chat/lead-demo' })
  place('lead1', '_all')
  live.plan('W1', '2026-12-22-demo', 'lead1', [])
  live.db.prepare("UPDATE hq_work SET room = '_all'").run()
  live.db
    .prepare("UPDATE works SET plan_path = ?, goal_text = 'go on', goal_source = 'lead'")
    .run(path)
  for (const [i, room] of rooms.entries()) {
    live.chat(`in-${room}`, { launchedBy: 'lead1' })
    place(`in-${room}`, room)
    live.lock('2026-12-22-demo', ['A2', 'B1'][i]!, `in-${room}`)
    live.wait(`wait of ${room}`, `in-${room}`)
  }
  live.chat('stranger')
  place('stranger', 'third')
  live.chat('homeless')
  live.db.prepare("UPDATE sessions SET workspace = NULL WHERE session_id = 'homeless'").run()
  live.wait('wait of the lead', 'lead1', live.start + MINUTE)
  live.db.prepare("UPDATE waitings SET person_id = 'p1', direction = 'on-them'").run()
  const result = await runPass({
    store,
    pulseDb: join(dir, 'pulse.db'),
    runsDir: join(dir, 'runs'),
    parts: [worksPart]
  })
  expect(result.errors).toEqual({})
  looked(Date.now() + 1000)
}

/** Says that the live base was read to the end at `goodAt`. */
function looked(goodAt: number, errors: Record<string, string> = {}): void {
  store.transaction('test', (tx) => tx.setState('health', { goodAt, passMs: 1, last: { errors } }))
}

/** `W1` and the rest as the chat `chat` may see them. */
function ask(ref: string | undefined, chat: string): WorkContext | null {
  const db = openToRead(dir)
  try {
    const answer = answerWork(db, chat, ref, 'context')
    return answer.found ? (JSON.parse(answer.text) as WorkContext) : null
  } finally {
    db.close()
  }
}

test('the work context answers in one call', async () => {
  await workIn(['acme'])
  store.transaction('test', (tx) => {
    const claim = { work_id: 'W1', chat_id: 'in-acme', at: 1 }
    tx.put('evidence', 'e1', { ...claim, kind: 'verified', claim: 'tests', outcome: '12 of 12' })
    tx.put('evidence', 'e2', { ...claim, kind: 'reported', claim: 'all done' })
  })
  const context = ask('2026-12-22-demo', 'in-acme')!
  expect(context).toMatchObject({
    work: 'W1',
    goal: 'every order ships in a day',
    goalSource: 'plan',
    asked: 'go on',
    lead: { chat: 'lead1', address: 'chat/lead-demo' }
  })
  expect(context.step).toMatchObject({ done: 1, total: 3 })
  expect(context.step!.open.map((row) => row.id)).toEqual(['A2', 'B1'])
  expect(context.waits.map((wait) => [wait.side, wait.who, wait.what])).toEqual([
    ['them', 'Ann', 'wait of acme'],
    ['them', 'Ann', 'wait of the lead']
  ])
  expect(context.decisions.map((decision) => decision.text)).toEqual([
    '24.12 03:20 the newest',
    '23.12 09:00 the middle',
    '2026-12-22 10:00 the oldest'
  ])
  expect(context.proof.checked.map((claim) => claim.claim)).toEqual(['tests → 12 of 12'])
  expect(context.proof.said.map((claim) => claim.claim)).toEqual(['all done'])
  for (const ref of ['W1', 'in-acme', 'acme/in-acme', 'chat/lead-demo']) {
    expect(ask(ref, 'lead1')?.work, ref).toBe('W1')
  }
})

test('a DONE in the plan is only said, never checked', async () => {
  await workIn(['acme'])
  const { proof } = ask('W1', 'in-acme')!
  expect(proof.checked).toEqual([])
  expect(proof.said.map((claim) => claim.claim)).toEqual(['A1 First: DONE'])
})

test('the work context keeps to the room', async () => {
  await workIn(['acme', 'other'])
  const context = ask('W1', 'in-acme')!
  // Its own row and wait; the lead's words and the plan's decisions may be about the other room.
  expect(context.step!.open.map((row) => row.id)).toEqual(['A2'])
  expect(context.waits.map((wait) => wait.what)).toEqual(['wait of acme'])
  expect(context.decisions).toEqual([])
  expect(context.links).toEqual([])
  expect(context.goal).toBe('go on')
  expect(JSON.stringify(context)).not.toMatch(/other|Third|the newest|wait of the lead/)
  expect(context.more.hidden).toBe(2 + 2 + 3)
  // A room that carries nothing here learns nothing, by any name of the work.
  for (const ref of ['W1', '2026-12-22-demo', 'in-acme', 'acme/in-acme', 'chat/lead-demo']) {
    expect(ask(ref, 'stranger'), ref).toBeNull()
  }
  expect(ask('W1', 'lead1')!.waits).toHaveLength(3)
})

test('a row given to another room leaves the room that had it', async () => {
  await workIn(['acme', 'other'])
  // Orca+ keeps one holder of a row; OGE keeps the former ones too.
  store.db
    .prepare("INSERT INTO works_lock VALUES ('in-other', 'W1', 'A2', ?)")
    .run(live.start + MINUTE)
  expect(ask('W1', 'in-acme')!.step!.open).toEqual([])
  expect(ask('W1', 'in-other')!.step!.open.map((row) => row.id)).toEqual(['A2', 'B1'])
})

test('a plan edited after the last look shows no rows to a room that shares it', async () => {
  await workIn(['acme', 'other'])
  const path = join(dir, 'runs', '2026-12-22-demo.md')
  writeFileSync(path, PLAN.replace('Second', 'Moved to the other room'))
  const later = new Date(Date.now() + 5000)
  utimesSync(path, later, later)
  expect(ask('W1', 'in-acme')!.step!.open).toEqual([])
  expect(ask('W1', 'lead1')!.step!.open).toHaveLength(2)
  looked(later.getTime() + 1000)
  expect(ask('W1', 'in-acme')!.step!.open.map((row) => row.id)).toEqual(['A2'])
  looked(later.getTime() + 1000, { 'read:works_lock': 'busy' })
  expect(ask('W1', 'in-acme')!.step!.open).toEqual([])
})

test('verify gives no key to a stranger on the port', async () => {
  await workIn(['acme'])
  const got: unknown[] = []
  const stranger = createServer((request, response) => {
    got.push(request.headers.authorization)
    response.writeHead(401, { 'x-oge-proof': 'x' }).end()
  })
  await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', () => resolve()))
  const { port } = stranger.address() as AddressInfo
  const verify = (at: number) =>
    verifyServe({ pulseDb: '', runsDir: '', args: [], home: dir, port: at, tx: store.as('test') })
  await expect(verify(port)).rejects.toThrow('it is not OGE')
  expect(got).toEqual([undefined])
  await new Promise((resolve) => stranger.close(resolve))
  await withServer(async (own) => expect((await verify(own))[0]).toBe('SAME 1/1'))
})

test('the room is the one on record for the asking chat', async () => {
  await workIn(['acme'])
  expect(ask(undefined, 'in-acme')?.work).toBe('W1')
  const db = openToRead(dir)
  try {
    // An unknown chat, one without a room, and the name of a room itself: refused, never taken for the room above.
    for (const chat of ['nobody', 'homeless', '_all', '']) {
      const { found, text } = answerWork(db, chat, 'W1', 'context')
      expect([found, text]).toEqual([false, `OGE has no room on record for the chat "${chat}".`])
    }
  } finally {
    db.close()
  }
})

test('the work context is read only', async () => {
  await workIn(['acme'])
  const db = openToRead(dir)
  try {
    expect(() => db.exec("UPDATE work SET title = 'x'")).toThrow(/readonly/)
    expect(() => db.exec('CREATE TABLE x (a)')).toThrow(/readonly/)
    const events = () => store.db.prepare('SELECT COUNT(*) AS n FROM event').get()?.n
    const before = events()
    expect(answerWork(db, 'in-acme', 'W1', 'context').found).toBe(true)
    expect(answerWork(db, 'in-acme', 'W1', 'note').found).toBe(true)
    expect(events()).toBe(before)
  } finally {
    db.close()
  }
})

test('a start note stays under two thousand tokens', async () => {
  await workIn(['acme'])
  const context = ask('W1', 'in-acme')!
  // Letters that cost more than one token each, and every list full.
  const long = (length: number): string => '\u{1f9ea}\u0449'.repeat(length / 2)
  const claims = Array.from({ length: 5 }, () => ({
    claim: long(240),
    by: long(80),
    at: 1,
    link: null
  }))
  const full: WorkContext = {
    ...context,
    title: long(200),
    goal: long(300),
    waits: Array.from({ length: 10 }, () => ({ ...context.waits[0]!, what: long(240) })),
    decisions: Array.from({ length: 5 }, () => ({ at: 1, text: long(400) })),
    proof: { checked: claims, failed: claims, said: claims }
  }
  const note = startNote(full)
  expect(tokensAtMost(note)).toBeLessThanOrEqual(2000)
  expect(note).toMatch(/Left out: [1-9]\d*;/)
  const short = startNote(context)
  expect(short).toContain('Goal (plan): every order ships in a day')
  expect(short).toContain('Left out: 0; of other rooms: 0.')
})

type Sent = { status: number; body: string }

function send(
  port: number,
  headers: Record<string, string>,
  body: string,
  options: { path?: string; method?: string } = {}
): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const call = request(
      {
        host: '127.0.0.1',
        port,
        path: options.path ?? '/mcp',
        method: options.method ?? 'POST',
        headers: { 'content-type': 'application/json', ...headers }
      },
      (response) => {
        let text = ''
        response.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: text }))
      }
    )
    call.on('error', reject)
    call.end(body)
  })
}

async function withServer(run: (port: number) => Promise<void>): Promise<void> {
  // Why twice: the server must know its own port to check the Host header.
  const probe = createWorkServer(dir, 0)
  const listen = (server: Server, port: number): Promise<number> =>
    new Promise((resolve) =>
      server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
    )
  const port = await listen(probe, 0)
  await new Promise((resolve) => probe.close(resolve))
  const server = createWorkServer(dir, port)
  await listen(server, port)
  try {
    await run(port)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

const rpc = (method: string, params: unknown = {}): string =>
  JSON.stringify({ jsonrpc: '2.0', id: 7, method, params })

test('a web page gets no answer from MCP', async () => {
  await workIn(['acme'])
  await withServer(async (port) => {
    const secret = serveSecret(dir)
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'serve.secret')).mode & 0o777).toBe(0o600)
    }
    const key = { authorization: `Bearer ${chatKey(secret, 'in-acme')}` }
    const forged = chatKey(secret, 'in-acme').split('.')[1]
    const status = async (
      headers: Record<string, string>,
      options: { path?: string; method?: string } = {}
    ): Promise<number> => (await send(port, headers, rpc('ping'), options)).status
    expect(await status(key)).toBe(200)
    expect(await status({ ...key, origin: 'https://example.com' })).toBe(403)
    expect(await status({ ...key, origin: `http://127.0.0.1:${port}` })).toBe(403)
    expect(await status({ ...key, origin: 'null' })).toBe(403)
    expect(await status({ ...key, 'sec-fetch-site': 'none' })).toBe(403)
    expect(await status({ ...key, host: `example.com:${port}` })).toBe(403)
    expect(await status({ ...key, 'content-type': 'text/plain' })).toBe(415)
    expect(await status(key, { method: 'GET' })).toBe(405)
    expect(await status(key, { path: '/' })).toBe(404)
    expect(await status({})).toBe(401)
    expect(await status({ authorization: 'Bearer x' })).toBe(401)
    // A key made for one chat does not speak for another.
    const other = `Bearer ${Buffer.from('lead1').toString('base64url')}.${forged}`
    expect(await status({ authorization: other })).toBe(401)
    expect((await send(port, key, 'x'.repeat(70_000))).status).toBe(413)
    expect((await send(port, key, '{')).status).toBe(400)
  })
})

test('MCP gives the very text of the command, for the chat of its key', async () => {
  await workIn(['acme'])
  await withServer(async (port) => {
    const secret = serveSecret(dir)
    const call = async (chat: string, method: string, params: unknown = {}) =>
      JSON.parse(
        (
          await send(
            port,
            { authorization: `Bearer ${chatKey(secret, chat)}` },
            rpc(method, params)
          )
        ).body
      )
    const hello = await call('in-acme', 'initialize', { protocolVersion: '2025-06-18' })
    expect(hello.result.protocolVersion).toBe('2025-06-18')
    const { tools } = (await call('in-acme', 'tools/list')).result
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(['work_get', 'work_note'])
    const db = openToRead(dir)
    try {
      for (const [name, form] of [
        ['work_get', 'context'],
        ['work_note', 'note']
      ] as const) {
        const { result } = await call('in-acme', 'tools/call', { name, arguments: { work: 'W1' } })
        expect(result.isError).toBe(false)
        expect(result.content[0].text).toBe(answerWork(db, 'in-acme', 'W1', form).text)
      }
    } finally {
      db.close()
    }
    const strange = await call('stranger', 'tools/call', {
      name: 'work_get',
      arguments: { work: 'W1' }
    })
    expect(strange.result.isError).toBe(true)
    expect(strange.result.content[0].text).toBe('No work "W1" in the room "third".')
    const own = await call('in-acme', 'tools/call', { name: 'work_get', arguments: {} })
    expect(JSON.parse(own.result.content[0].text).work).toBe('W1')
    const nobody = await call('nobody', 'tools/call', {
      name: 'work_get',
      arguments: { work: 'W1' }
    })
    expect(nobody.result).toMatchObject({
      isError: true,
      content: [{ text: 'OGE has no room on record for the chat "nobody".' }]
    })
  })
})

test('a taken port is a problem on record, not a crash', async () => {
  await withServer(async (port) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const service = startServing({ home: dir, port })!
    try {
      await vi.waitFor(() => expect(service.problem()).toContain('EADDRINUSE'))
    } finally {
      service.stop()
      vi.restoreAllMocks()
    }
  })
  expect(startServing({ home: dir })).toBeNull()
})
