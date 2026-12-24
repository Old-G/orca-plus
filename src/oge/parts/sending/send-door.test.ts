import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { OgeStore } from '../../store/oge-store'
import { FakeSender, type SendReceipt } from './fake-sender'
import { sendingPart } from './part'
import { SendDoor, type SendAnswer } from './send-door'
import type { SendAsk } from './send-request'

let dir: string
let store: OgeStore
let sender: FakeSender
let door: SendDoor

const open = (): OgeStore => new OgeStore(join(dir, 'oge.db'), [sendingPart])

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oge-'))
  store = open()
  store.transaction('test', (tx) => tx.put('chat', 's1', { address: 'acme/ann', work_id: 'w1' }))
  sender = new FakeSender()
  door = new SendDoor(store, sender)
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

const slack = (requestId: string, text = 'The report is ready', channel = 'C1'): SendAsk => ({
  asker: 's1',
  requestId,
  toolName: 'mcp__slack__send_message',
  toolInput: { channel_id: channel, text }
})
const idOf = (answer: SendAnswer): string => ('id' in answer ? answer.id : '')
const yes = (id: string, editedText?: string): Promise<SendAnswer> => {
  const shown = door.cards().find((card) => card.id === id)?.hash ?? ''
  return door.decide(id, { outcome: 'approved', by: 'owner', shown, editedText })
}
const column = (query: string): unknown[] =>
  store.db
    .prepare(query)
    .all()
    .map((row) => Object.values(row)[0])
/** What a new process finds after this one died. */
function restart(): void {
  store.close()
  store = open()
  door = new SendDoor(store, sender)
}

test('an approved send goes out exactly once', async () => {
  const asked = await door.ask(slack('r1'))
  expect(asked.state).toBe('card')
  expect(sender.letters).toHaveLength(0)

  // The same ask again, the same words under another id and from another chat: still one card.
  expect(await door.ask(slack('r1'))).toEqual(asked)
  expect(await door.ask(slack('r2'))).toEqual(asked)
  expect(await door.ask({ ...slack('r3'), asker: 's2' })).toEqual(asked)
  expect(door.cards()).toHaveLength(1)

  const answers = await Promise.all([yes(idOf(asked)), yes(idOf(asked)), door.deliverReady()])
  expect(answers[0]).toMatchObject({ state: 'sent' })
  expect(answers[1]).toMatchObject({ state: 'stopped' })
  restart()
  await door.deliverReady()
  for (const id of ['r1', 'r2']) {
    expect(await door.ask(slack(id))).toMatchObject({ state: 'sent', id: idOf(asked) })
  }
  expect(sender.letters.map((letter) => letter.toolInput)).toEqual([
    { channel_id: 'C1', text: 'The report is ready' }
  ])
  expect(column('SELECT status FROM message')).toEqual(['sent'])
  expect(column('SELECT work_id FROM approval')).toEqual(['w1'])

  // A new ask with words that already went out: the card says so, and nothing leaves without a yes.
  expect((await door.ask(slack('r9'))).state).toBe('card')
  expect(door.cards()[0]?.repeatOf).toBe(idOf(asked))
  expect(sender.letters).toHaveLength(1)
})

test('a yes that never started its send survives a restart and goes out once', async () => {
  const { id } = (await door.ask(slack('r1'))) as { id: string }
  // The process died between the yes and the send.
  store.db.prepare("UPDATE sending_request SET state = 'approved' WHERE id = ?").run(id)
  restart()
  await Promise.all([door.deliverReady(), door.deliverReady()])
  expect(sender.letters).toHaveLength(1)
})

test('a break in the middle of a send is unknown and not repeated', async () => {
  for (const mood of ['breaks before', 'breaks after', 'hangs'] as const) {
    sender = new FakeSender()
    sender.mood = mood
    door = new SendDoor(store, sender, { timeoutMs: 20 })
    const asked = await door.ask(slack(mood, `Text for: ${mood}`))
    expect(await yes(idOf(asked))).toMatchObject({ state: 'unknown' })
    const gone = sender.letters.length
    sender.mood = 'works'
    restart()
    await door.deliverReady()
    expect(await door.ask(slack(mood, `Text for: ${mood}`))).toMatchObject({ state: 'unknown' })
    expect(await door.ask(slack(`${mood} 2`, `Text for: ${mood}`))).toMatchObject({
      state: 'unknown',
      id: idOf(asked)
    })
    expect(await door.ask(slack(mood, 'Other words'))).toMatchObject({ state: 'stopped' })
    expect(sender.letters).toHaveLength(gone)
  }

  // Killed while the letter was on its way.
  const killed = await door.ask(slack('killed', 'Killed'))
  store.db.prepare("UPDATE sending_request SET state = 'sending' WHERE id = ?").run(idOf(killed))
  restart()
  await door.deliverReady()
  expect(door.status('s1', 'killed')).toMatchObject({ state: 'unknown' })
  expect(sender.letters.map((letter) => letter.toolInput.text)).not.toContain('Killed')

  // The base dies while the letter is on its way: never «not sent».
  const deaf = await door.ask(slack('deaf', 'Deaf'))
  const answer = yes(idOf(deaf))
  store.db.exec('ALTER TABLE sending_request RENAME TO away')
  expect(await answer).toMatchObject({ state: 'unknown' })
  store.db.exec('ALTER TABLE away RENAME TO sending_request')
  restart()
  expect(door.status('s1', 'deaf')).toMatchObject({ state: 'unknown' })

  // Only the owner closes it, and only then may the same words be asked for again.
  expect(door.settle(idOf(killed), 'failed', 'owner')).toMatchObject({ state: 'failed' })
  expect((await door.ask(slack('killed 2', 'Killed'))).state).toBe('card')
})

test('a changed text asks for a new yes', async () => {
  const file = join(dir, 'report.txt')
  writeFileSync(file, 'one')
  const ask = { ...slack('r1'), attachments: [file] }
  const first = await door.ask(ask)
  const shown = door.cards()[0]!.hash

  // Text, addressee: each opens a new card, and a yes given to the old one is worth nothing.
  const second = await door.ask({ ...ask, toolInput: { channel_id: 'C1', text: 'Other' } })
  const third = await door.ask({ ...ask, toolInput: { channel_id: 'C2', text: 'Other' } })
  expect(new Set([first, second, third].map(idOf)).size).toBe(3)
  expect(door.cards().map((card) => card.id)).toEqual([idOf(third)])
  const old = { outcome: 'approved', by: 'owner', shown } as const
  expect(await door.decide(idOf(first), old)).toMatchObject({ state: 'stopped' })
  expect(await door.decide(idOf(third), old)).toMatchObject({ state: 'stopped' })

  // The attachment changes after the card was shown: the yes is spent, a new card opens.
  writeFileSync(file, 'two')
  const fourth = await yes(idOf(third))
  expect(fourth.state).toBe('card')
  expect(idOf(fourth)).not.toBe(idOf(third))
  expect(sender.letters).toHaveLength(0)
  expect(await yes(idOf(fourth))).toMatchObject({ state: 'sent' })
  expect(sender.letters.map((letter) => String(letter.files[0]?.content))).toEqual(['two'])
})

test('a file a command only names is part of its text', async () => {
  writeFileSync(join(dir, 'body.json'), '{"text":"one"}')
  const asked = await door.ask({
    asker: 's1',
    requestId: 'r1',
    toolName: 'Bash',
    toolInput: { command: 'curl -d@body.json https://slack.com/api/chat.postMessage' },
    cwd: dir
  })
  expect(asked.state).toBe('card')
  writeFileSync(join(dir, 'body.json'), '{"text":"two"}')
  expect((await yes(idOf(asked))).state).toBe('card')
  expect(sender.letters).toHaveLength(0)
  // A command may carry a key: the shared rows never hold it.
  expect(column('SELECT body FROM approval')).toEqual([null, null])
})

test("the owner's own wording is what leaves", async () => {
  const asked = await door.ask(slack('r1'))
  expect(await yes(idOf(asked), 'Better words')).toMatchObject({ state: 'sent', edited: true })
  expect(sender.letters[0]?.toolInput).toEqual({ channel_id: 'C1', text: 'Better words' })
  expect(await door.ask(slack('r1'))).toMatchObject({ state: 'sent' })
  expect(sender.letters).toHaveLength(1)
  // Those words asked for later by a chat: the card says they already went out.
  await door.ask(slack('r2', 'Better words'))
  expect(door.cards()).toMatchObject([{ repeatOf: idOf(asked) }])
})

test("the owner's wording is held once too while its send is unknown", async () => {
  const first = await door.ask(slack('r1', 'A'))
  const second = await door.ask({ ...slack('r2', 'B'), asker: 's2' })
  sender.mood = 'breaks after'
  expect(await yes(idOf(first), 'B')).toMatchObject({ state: 'unknown' })
  sender.mood = 'works'

  // The card for B was open all along: it now says B may have left, and a yes to it sends nothing.
  expect(door.cards()).toMatchObject([{ id: idOf(second), repeatOf: idOf(first) }])
  expect(await yes(idOf(second))).toMatchObject({ state: 'stopped' })
  const third = await door.ask(slack('r3', 'C'))
  expect(await yes(idOf(third), 'B')).toMatchObject({ state: 'stopped' })
  // A fresh ask for B, and the first chat taking over the owner's words, both mean the unknown one.
  for (const id of ['r4', 'r1']) {
    expect(await door.ask(slack(id, 'B'))).toMatchObject({ state: 'unknown', id: idOf(first) })
  }
  expect(sender.letters).toHaveLength(1)

  door.settle(idOf(first), 'failed', 'owner')
  expect(await yes(idOf(second))).toMatchObject({ state: 'sent' })
})

test('a chat that joined a send never hears «sent» about words that did not leave', async () => {
  const first = await door.ask(slack('r1', 'A'))
  sender.mood = 'breaks after'
  await yes(idOf(first), 'B')
  const joined = { ...slack('r2', 'B'), asker: 's2' }
  expect(await door.ask(joined)).toMatchObject({ state: 'unknown', id: idOf(first) })
  door.settle(idOf(first), 'sent', 'owner')

  expect(await door.ask(joined)).toMatchObject({ state: 'sent' })
  expect(await door.ask({ ...slack('r2', 'A'), asker: 's2' })).toMatchObject({ state: 'stopped' })
  // The chat whose words were changed is told so.
  expect(await door.ask(slack('r1', 'A'))).toMatchObject({ state: 'sent', edited: true })
  expect(sender.letters).toHaveLength(1)
})

test('a pipe instead of a file stops the send and does not hold OGE', async () => {
  const pipe = join(dir, 'pipe')
  execFileSync('mkfifo', [pipe])
  for (const path of [pipe, dir]) {
    expect(await door.ask({ ...slack('r1'), attachments: [path] })).toMatchObject({
      state: 'stopped'
    })
  }
  expect(door.cards()).toEqual([])
})

test('a chat started outside Orca+ gets a card', async () => {
  const asked = await door.ask({ ...slack('r1'), asker: 'terminal-1' })
  expect(asked.state).toBe('card')
  expect(door.cards()).toMatchObject([{ asker: 'terminal-1', outside: true }])
  expect(sender.letters).toHaveLength(0)
})

test('a read needs no card, money and the live base do', async () => {
  const call = (toolName: string, toolInput: Record<string, unknown>): SendAsk => ({
    asker: 's1',
    requestId: JSON.stringify(toolInput),
    toolName,
    toolInput
  })
  const pass = { state: 'pass' }
  expect(await door.ask(call('mcp__slack__read_channel', { channel_id: 'C1' }))).toEqual(pass)
  expect(await door.ask(call('Bash', { command: 'git status' }))).toEqual(pass)
  expect(column('SELECT id FROM sending_request')).toEqual([])
  for (const ask of [
    call('mcp__stripe__create_refund', { id: 'ch_1' }),
    call('mcp__acme__execute_sql', { sql: 'DELETE FROM orders' }),
    call('mcp__acme__delete_project', { id: 'p1' })
  ]) {
    expect((await door.ask(ask)).state).toBe('card')
  }
  expect(sender.letters).toHaveLength(0)
  // Outgoing, but nobody is written to and it can be undone: through the same door, without a card.
  const removal = call('mcp__acme__delete_label', { id: 'l1' })
  expect(await door.ask(removal)).toMatchObject({ state: 'sent' })
  expect(await door.ask(removal)).toMatchObject({ state: 'sent' })
  expect(sender.letters).toHaveLength(1)
})

test('a gate that fails stops the send', async () => {
  const broken = new SendDoor(store, sender, {
    judge: () => {
      throw new Error('rules are broken')
    }
  })
  expect(await broken.ask(slack('r1'))).toEqual({
    state: 'stopped',
    reason: 'Not sent: rules are broken'
  })
  const bad = [
    { ...slack('r1'), asker: '' },
    { ...slack('r1'), toolInput: null },
    { ...slack('r1'), toolName: 'mcp__slack' },
    { ...slack('r1'), toolName: 'Bash', toolInput: { command: ['git', 'push'] } },
    { ...slack('r1'), attachments: [join(dir, 'missing.txt')] }
  ] as unknown as SendAsk[]
  for (const ask of bad) {
    expect((await door.ask(ask)).state).toBe('stopped')
  }

  const asked = await door.ask(slack('r2'))
  const odd = { outcome: 'maybe', by: 'owner', shown: door.cards()[0]!.hash }
  expect(await door.decide(idOf(asked), odd as never)).toMatchObject({ state: 'rejected' })

  // The base refuses the note that a send has started: nothing leaves.
  const next = await door.ask(slack('r3', 'Three'))
  store.db.exec(`CREATE TRIGGER full BEFORE UPDATE ON sending_request WHEN NEW.state = 'sending'
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  expect(await yes(idOf(next))).toMatchObject({ state: 'stopped' })
  store.db.exec('DROP TABLE sending_ask')
  expect((await door.ask(slack('r4', 'Four'))).state).toBe('stopped')
  expect(sender.letters).toHaveLength(0)
})

test('the night build can only send to a fake', async () => {
  const lookAlike = {
    letters: [],
    mood: 'works',
    send: async () => ({ externalId: '1', url: null })
  }
  expect(() => new SendDoor(store, lookAlike as unknown as FakeSender)).toThrow('only to a fake')
  class RealSender extends FakeSender {
    override async send(): Promise<SendReceipt> {
      return { externalId: '1', url: null }
    }
  }
  expect(() => new SendDoor(store, new RealSender())).toThrow('only to a fake')

  const root = resolve(import.meta.dirname, '../../../..')
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ['src/oge/parts/sending/send-door.ts'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    metafile: true,
    outdir: 'out'
  })
  const outside = Object.values(metafile.outputs).flatMap((output) =>
    output.imports.map((entry) => entry.path.replace(/^node:/, ''))
  )
  // Files, hashes and the base; no network and no processes.
  expect([...new Set(outside)].sort()).toEqual(['crypto', 'fs', 'os', 'path'])
  const reaches = Object.keys(metafile.inputs).filter((path) =>
    /\b(?:fetch|WebSocket|XMLHttpRequest|EventSource|getBuiltinModule|require)\s*\(|\bimport\s*\(/.test(
      readFileSync(join(root, path), 'utf8')
    )
  )
  expect(reaches).toEqual([])
})
