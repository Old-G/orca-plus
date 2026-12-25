import { expect, it, vi } from 'vitest'
import {
  db,
  commands,
  watch,
  phone,
  add,
  oge,
  oldRoute,
  closeChat,
  shown,
  chosenOf,
  call,
  promptOf,
  send,
  close,
  later,
  open,
  actionOf,
  logged,
  comment,
  linkOf,
  slackRows,
  slackKept,
  setEngine
} from './oge-actions.test-fixture'
import { hqCardFromThread } from '../../shared/hq-card-from-thread'
import { hqIntakeBellItem, hqIntakePrompt, readHqIntake } from '../../shared/hq-slack-intake'
import type { HqIntakeSelection } from '../../shared/hq-slack-intake'
import type { PulseInboxItem } from '../../shared/pulse-types'
import { capture } from './hq-legacy-route-host.test-fixture'

/** As the page writes it when the head has a thread; `gave`: its messages Slack returned with words. */
const pagePrompt = (
  card: PulseInboxItem,
  gave: readonly [string, string][],
  links: string[] = []
) =>
  hqIntakePrompt(
    hqCardFromThread(readHqIntake(card.refId)!, {
      lines: ['You: hello', ...gave.map(([, words]) => `Ann: ${words}`)],
      links,
      read: gave.map(([ts]) => ts)
    }),
    { projectName: null, note: '' }
  )
const tsOf = (n: number) => `${1_800_000_000 + n}.000100`

it('a send from a folded card carries the text of every line', async () => {
  const ids = [add(1), add(2, { threadTs: '1700000000.000100' }), add(3)]
  await oge(ids)
  const card = await shown()
  const thread = pagePrompt(card, [[tsOf(1), 'message 1']])
  expect(await call('hqIntake:sendToSession', 'c1', thread, chosenOf(card))).toMatchObject({
    ok: true
  })
  expect(capture.sessions).toEqual(['c1'])
  const [said] = capture.committed
  expect(said.match(/message 1/g)).toHaveLength(1)
  for (const n of [2, 3]) {
    expect(said).toContain(
      `Ann: message ${n}\n(https://acme.slack.com/archives/D1/p180000000${n}000100)`
    )
  }
  expect(said).toMatch(/"""\nYou: hello[^"]*message 3[^"]*\n"""/)
  expect(ids.map(actionOf)).toEqual(['sent', 'sent', 'sent'])
})

it.each(['all', 'some', 'none'])(
  'a folded card goes from the window with one source per message, %s read',
  async (gave) => {
    const root = { threadTs: '1700000000.000100' }
    const ids = [
      add(1, { ...root, text: 'old order', links: ['https://acme.test/old'] }),
      add(2, { ...root, text: 'said by voice' })
    ]
    await oge(ids)
    const card = await shown()
    const code = 'deploy:\n    image: new'
    const all: [string, string][] = [
      [tsOf(1), code],
      [tsOf(2), 'said anew']
    ]
    const prompt = pagePrompt(card, gave === 'all' ? all : gave === 'some' ? all.slice(0, 1) : [])
    expect(await call('hqIntake:sendToSession', 'c1', prompt, chosenOf(card))).toMatchObject({
      ok: true
    })
    const [said] = capture.committed
    const has = (words: string) => said.includes(words)
    expect([code, 'old order', 'acme.test/old', 'said anew', 'said by voice'].map(has)).toEqual(
      {
        all: [true, false, false, true, false],
        some: [true, false, false, false, true],
        none: [false, true, true, false, true]
      }[gave]
    )
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  }
)

it('a new chat from a folded card gets every line and every line closes', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  capture.worktree = 'repo::/repo'
  const card = await shown()
  const started = await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
  expect(started).toMatchObject({ sessionId: 'new' })
  expect(capture.committed[0]).toContain('message 1\nmessage 2')
  await close(card, 'sent', 'new')
  expect(open()).toEqual([])
  expect(await logged(1)).toMatchObject([{ action: 'start', chosen: 'new', size: 2 }])
})

it('a chat that has the first message still gets the ones folded under it', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  vi.spyOn(commands.pulseRouter(), 'sends').mockImplementation(() => [])
  const router = commands.pulseRouter()
  vi.spyOn(commands, 'pulseRouter').mockReturnValue({
    ...router,
    sends: (key: string) =>
      key.endsWith('1800000001.000100')
        ? [{ chat: 'c1', at: 1, refusedAt: null } as ReturnType<typeof router.sends>[number]]
        : []
  })
  expect(await send(await shown())).toMatchObject({ ok: true })
  expect(capture.committed[0]).toContain('message 2')
})

it('a skip from a folded card closes every line', async () => {
  const ids = [add(1), add(2), add(3)]
  await oge(ids)
  await close(await shown(), 'skipped')
  expect(ids.map(actionOf)).toEqual(['skipped', 'skipped', 'skipped'])
})

it('a folded card whose line changed is refused and nothing closes', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  const row = db.getInboxItem(ids[1])!
  const grown = hqIntakeBellItem({ ...readHqIntake(row.refId)!, text: 'message 2, and not that' })
  db.setInboxCard(ids[1], { title: grown.title, body: null, refId: grown.refId ?? null })
  const refused = async () => {
    expect(await send(card)).toEqual({ ok: false, reason: 'gone' })
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    await expect(
      phone('pulse.markInboxDone', { id: card.id, action: 'done', confirmedRef: card.refId })
    ).rejects.toThrow(/request changed/)
    expect(await later(card)).toMatchObject({ ok: false })
  }
  await refused()
  expect(open().sort()).toEqual([...ids].sort())
  db.markInboxDone(ids[1], 'done')
  await refused()
  expect(open()).toEqual([ids[0]])
  expect(capture.committed).toEqual([])
  expect(db.listWaitings({})).toEqual([])
})

it('a card pressed after a restart is refused, not closed by its first line', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  setEngine('orca')
  await commands.pulseReadInbox(false)
  setEngine('oge')
  // What a restart leaves: the page still holds the folded card, main has no memory of it.
  const lost = {
    ...card,
    refId: JSON.stringify({ ...JSON.parse(card.refId!), summary: 'other words' })
  }
  await expect(close(lost, 'skipped')).rejects.toThrow(/request changed/)
  await expect(
    phone('pulse.markInboxDone', { id: card.id, action: 'done', confirmedRef: lost.refId })
  ).rejects.toThrow(/request changed/)
  expect(open()).toHaveLength(2)
  // Read names no card: only the row itself.
  commands.pulseMarkInboxRead(card.id)
  expect(ids.map((id) => db.getInboxItem(id)!.readAt !== null)).toEqual([true, false])
})

it('a second press sends nothing twice', async () => {
  const channel = { channel: 'C1', venue: 'channel', directRequest: undefined } as const
  const ids = [add(1, channel), add(2, channel)]
  await oge(ids)
  const card = await shown()
  expect(card.engine?.members).toHaveLength(2)
  await Promise.all([send(card), send(card)])
  expect(await send(card)).toMatchObject({ ok: false })
  expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  await close(card, 'sent', 'c1')
  expect(capture.committed).toHaveLength(1)
  expect(open()).toEqual([])
})

it('a send still under way is only asked about, then closes every line', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  capture.sent = null
  capture.settlement = 'pending'
  expect(await send(card)).toMatchObject({ ok: false, intakeStatus: 'pending' })
  expect(open()).toHaveLength(2)
  expect(await send(card, 'c2')).toMatchObject({ ok: false })
  capture.settlement = 'accepted'
  expect(await send(card, 'c1', { check: true })).toMatchObject({ ok: true })
  expect(capture.committed).toHaveLength(1)
  expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
})

it("OGE's address in another room is refused, the owner's own pick is not", async () => {
  const ids = [add(1), add(2)]
  await oge(ids, { trust: 'hint', chat: 'away', name: 'other' })
  const card = await shown()
  expect(await send(card, 'away')).toEqual({ ok: false, reason: 'no-chat' })
  expect(capture.committed).toEqual([])
  expect(open()).toHaveLength(2)
  expect(await send(card, 'away', { note: '' })).toMatchObject({ ok: true })
})

it('a line from a thread of another room stops the whole card, for a chat and for a new one', async () => {
  const ids = [add(1), add(2, { threadTs: '1600000000.000100' })]
  await oge(ids)
  capture.worktree = 'repo::/repo'
  const card = await shown()
  expect(card.engine?.members).toHaveLength(2)
  expect(await send(card)).toEqual({ ok: false, reason: 'no-chat' })
  expect(
    await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
  ).toBeNull()
  expect(capture.committed).toEqual([])
  expect(open()).toHaveLength(2)
  // His own pick of the same chat is his to make.
  expect(await send(card, 'c1', { note: '' })).toMatchObject({ ok: true })
})

it('equal words in two threads reach the chat and the note as two messages', async () => {
  const yes = { text: 'yes, ship it' }
  const ids = [
    add(1, { ...yes, threadTs: '1700000000.000100' }),
    add(2, { ...yes, threadTs: '1700000005.000100' })
  ]
  await oge([ids[0]])
  await later(await shown())
  await oge(ids)
  const card = await shown()
  await later(card)
  expect(db.listWaitings({ status: 'open' })).toHaveLength(2)
  const thread = pagePrompt(card, [[tsOf(1), 'yes, ship it']])
  await call('hqIntake:sendToSession', 'c1', thread, chosenOf(card))
  // One as the thread gives it, one from the thread nobody read.
  expect(capture.committed[0].match(/yes, ship it/g)).toHaveLength(2)
  expect(capture.committed[0]).toContain('/D1/p1800000002000100')
})

it('a card on screen acts on the lines it showed, not on one that joined since', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const old = await shown()
  const late = add(3)
  await oge([...ids, late])
  expect((await shown()).engine?.members).toHaveLength(3)
  await later(old)
  expect(db.getInboxItem(late)!.readAt).toBeNull()
  expect(db.listWaitings({ status: 'open' })).toHaveLength(1)
  commands.pulseMarkInboxRead(old.id, old.refId)
  expect(db.getInboxItem(late)!.readAt).toBeNull()
  commands.pulseMarkSeenInboxDone(old.id, 'done', old.refId)
  expect(open()).toEqual([late])
})

it('the phone acts on a folded card as the Mac does', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const [card] = (await phone('pulse.listInbox', {})) as PulseInboxItem[]
  const late = add(3)
  await oge([...ids, late])
  expect(commands.pulseListSeenInbox()[0].engine?.members).toHaveLength(3)
  await phone('pulse.markInboxRead', { id: card.id, confirmedRef: card.refId })
  const read = [...ids, late].map((id) => db.getInboxItem(id)!.readAt !== null)
  expect(read).toEqual([true, true, false])
  await phone('pulse.markInboxDone', { id: card.id, action: 'done', confirmedRef: card.refId })
  expect([...ids, late].map(actionOf)).toEqual(['done', 'done', null])
  expect(open()).toEqual([late])
})

it('Later keeps every line in one note and a line that came after it in its own', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const card = await shown()
  await later(card)
  const late = add(3)
  await oge([...ids, late])
  const grown = await shown()
  await later(grown)
  await later(grown)
  const details = db.listWaitings({ status: 'open' }).map((note) => note.detail ?? '')
  expect(details).toHaveLength(2)
  expect(details.filter((detail) => detail.includes('\nmessage 1\nmessage 2\n'))).toHaveLength(1)
  expect(details.filter((detail) => detail.endsWith('\nmessage 3'))).toHaveLength(1)
})

/** What the collector does with a reply that joins a row: the same link, one more id. */
function grow(id: string, n: number, text: string): void {
  const intake = readHqIntake(db.getInboxItem(id)!.refId)!
  const grown = hqIntakeBellItem({
    ...intake,
    text: `${intake.text}\n${text}`,
    more: [...(intake.more ?? []), `${1_800_000_000 + n}.000100`]
  })
  db.setInboxCard(id, { title: grown.title, body: null, refId: grown.refId ?? null })
}

it('Later again keeps what joined a saved line, and a send closes every note of it', async () => {
  const channel = { channel: 'C1', venue: 'channel', directRequest: undefined } as const
  const ids = [add(1, channel), add(2, channel)]
  await oge(ids)
  await later(await shown())
  grow(ids[1], 3, 'and this')
  await later(await shown())
  await later(await shown())
  const notes = () => db.listWaitings({ status: 'open' }).map((note) => note.detail ?? '')
  expect(notes()).toHaveLength(2)
  expect(notes().filter((detail) => detail.includes('and this'))).toHaveLength(1)
  grow(ids[1], 4, 'and that')
  await later(await shown())
  expect(notes()).toHaveLength(3)
  await close(await shown(), 'skipped')
  expect(notes()).toEqual([])
})

it('a single card that grew after it was shown is refused, and stays unread', async () => {
  const id = add(1, { channel: 'C1', venue: 'channel', directRequest: undefined })
  for (const hinted of [true, false]) {
    await oge(hinted ? [id] : ['other'])
    const card = await shown()
    expect(!!card.engine).toBe(hinted)
    grow(id, hinted ? 2 : 3, 'and this')
    expect(await later(card)).toMatchObject({ ok: false })
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    expect(() => commands.pulseMarkSeenInboxDone(id, 'done', card.refId)).toThrow(/request changed/)
    commands.pulseMarkInboxRead(id, card.refId)
    expect(db.getInboxItem(id)).toMatchObject({ readAt: null, doneAt: null })
  }
})

it('a card shown by OGE that grew is refused also after the switch back to Old', async () => {
  const id = add(1)
  for (const hinted of [true, false]) {
    setEngine('oge')
    await oge(hinted ? [id] : ['other'])
    const card = await shown()
    grow(id, hinted ? 2 : 3, 'and this')
    setEngine('orca')
    await watch.check()
    const done = { id, action: 'done', confirmedRef: card.refId }
    await expect(phone('pulse.markInboxDone', done)).rejects.toThrow(/request changed/)
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    expect(await later(card)).toMatchObject({ ok: false })
    expect(open()).toEqual([id])
  }
  await close(await shown(), 'skipped')
  expect(open()).toEqual([])
})

it('with the old router every action is what it was', async () => {
  const ids = [add(1), add(2), add(3), add(4)]
  await oge(ids)
  setEngine('orca')
  const rows = await commands.pulseReadInbox(false)
  const row = (id: string) => rows.find((item) => item.id === id)!
  expect(rows).toEqual(db.listInbox())
  await phone('pulse.markInboxRead', { id: ids[0] })
  expect(db.listInbox().filter((item) => item.readAt !== null)).toHaveLength(1)
  const prompt = promptOf(row(ids[0]))
  expect(await send(row(ids[0]), 'away')).toMatchObject({ ok: true })
  expect(capture.committed).toEqual([prompt])
  await close(row(ids[0]), 'sent', 'away')
  await close(row(ids[1]), 'skipped')
  await phone('pulse.markInboxDone', { id: ids[2], action: 'done' })
  expect(ids.map(actionOf)).toEqual(['sent', 'skipped', 'done', null])
  expect(open()).toEqual([ids[3]])
})

it('each action records who decided', async () => {
  const ids = [add(1), add(2)]
  await oge(ids)
  const folded = await shown()
  await later(folded)
  await logged(1)
  await send(folded)
  await close(folded, 'sent', 'c1')
  await logged(2)
  const unknown = add(3)
  await oge([unknown], { trust: 'sort', chat: null, name: null })
  await close(await shown(), 'skipped')
  await logged(3)
  const quiet = add(4)
  await close(await shown(), 'skipped')
  await logged(4)
  setEngine('orca')
  const old = add(5)
  await oge([old])
  await shown()
  await phone('pulse.markInboxDone', { id: old, action: 'done' })
  expect(actionOf(quiet)).toBe('skipped')
  const by = { engine: 'oge', why: null, orca: null, oge: 'c1', trust: 'exact', size: 2 }
  const alone = { engine: 'orca', orca: null, oge: null, trust: null, size: 1, chosen: null }
  expect(await logged(5)).toEqual([
    { ...by, action: 'later', chosen: null },
    { ...by, action: 'send', chosen: 'c1' },
    { ...alone, why: 'sort', trust: 'sort', action: 'skip' },
    { ...alone, why: 'no-answer', action: 'skip' },
    { ...alone, why: null, oge: 'c1', trust: 'exact', action: 'done' }
  ])
})

it.each(['gitlab', 'clickup'] as const)(
  'a folded external card sends every link: %s',
  async (channel) => {
    // The second link starts with the first one: it must not pass for it.
    const ids = [comment(12, channel), comment(1, channel), comment(123, channel)]
    await oge(ids)
    const card = await shown()
    expect(card.engine?.members).toHaveLength(3)
    expect(await send(card)).toMatchObject({ ok: true })
    expect(capture.sessions).toEqual(['c1'])
    const said = capture.committed[0].split(/[\s()]+/)
    for (const n of [12, 1, 123]) {
      expect(said).toContain(linkOf(n, channel))
    }
    expect(ids.map(actionOf)).toEqual(['sent', 'sent', 'sent'])
    // The window's own close of the card it sent, and a second press.
    await close(card, 'sent', 'c1')
    expect(await send(card)).toMatchObject({ ok: false })
    expect(capture.committed).toHaveLength(1)
    expect(await logged(1)).toMatchObject([{ action: 'send', chosen: 'c1', size: 3 }])
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'a new chat from a folded external card gets every link: %s',
  async (channel) => {
    const ids = [comment(1, channel), comment(2, channel)]
    await oge(ids)
    capture.worktree = 'repo::/repo'
    const card = await shown()
    expect(
      await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
    ).toMatchObject({ sessionId: 'new' })
    expect(capture.committed[0]).toContain(linkOf(2, channel))
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'a folded external card closes every line, and none when one changed: %s',
  async (channel) => {
    const ids = [comment(1, channel), comment(2, channel)]
    await oge(ids)
    const card = await shown()
    const row = db.getInboxItem(ids[1])!
    const intake = readHqIntake(row.refId)!
    const write = (text: string) =>
      db.setInboxCard(ids[1], {
        title: row.title,
        body: null,
        refId: JSON.stringify({ ...intake, text })
      })
    write('edited')
    expect(await send(card)).toEqual({ ok: false, reason: 'gone' })
    await expect(close(card, 'skipped')).rejects.toThrow(/request changed/)
    expect(open()).toHaveLength(2)
    expect(capture.committed).toEqual([])
    write(intake.text)
    await close(card, 'skipped')
    expect(ids.map(actionOf)).toEqual(['skipped', 'skipped'])
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'words the owner had before him still go with every link: %s',
  async (channel) => {
    const ids = [comment(12, channel), comment(1, channel)]
    await oge(ids)
    capture.worktree = 'repo::/repo'
    const card = await shown()
    const own = promptOf(card)
      .replaceAll(linkOf(12, channel), '')
      .replaceAll(linkOf(1, channel), '')
    await call('hqIntake:sendToSession', 'c1', own, { ...chosenOf(card), text: 'my words' })
    const said = capture.committed[0].split(/[\s()]+/)
    expect(said).toContain(linkOf(12, channel))
    expect(said).toContain(linkOf(1, channel))
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
  }
)

it.each([
  ['a folded card that grew', [1, 2], [1, 2, 3], [3]],
  ['a single card that was folded', [1], [1, 2], [2]],
  ['a fold that fell apart', [1, 2], [1], []]
])('a GitLab line waiting in one chat never goes to a second: %s', async (_, first, then, left) => {
  const ids = [comment(1, 'gitlab'), comment(2, 'gitlab'), comment(3, 'gitlab')]
  const some = (which: number[]) => which.map((n) => ids[n - 1])
  const cardOne = async () =>
    (await commands.pulseReadInbox(false)).find((item) => item.id === ids[0])!
  capture.worktree = 'repo::/repo'
  capture.sent = null
  capture.settlement = 'pending'
  await oge(some(first))
  expect(await send(await cardOne())).toMatchObject({ intakeStatus: 'pending', waitingFor: 'c1' })
  await oge(some(then))
  const later = await cardOne()
  expect(await send(later, 'c2')).toMatchObject({ intakeStatus: 'pending', waitingFor: 'c1' })
  expect(
    await call('hqIntake:prepareStart', 'repo::/repo', promptOf(later), chosenOf(later))
  ).toEqual({ status: 'pending', waitingFor: 'c1' })
  expect(new Set(capture.sessions)).toEqual(new Set(['c1']))
  expect(new Set(capture.operations.slice(-3)).size).toBe(1)

  // Taken there: only what that chat was given closes, and the rest may go on its own.
  capture.settlement = 'accepted'
  expect(await send(later, 'c2')).toEqual({ ok: false, reason: 'gone' })
  expect(new Set(capture.sessions)).toEqual(new Set(['c1']))
  expect(some(first).map(actionOf)).toEqual(first.map(() => 'sent'))
  expect(some(left).map(actionOf)).toEqual(left.map(() => null))
})

it('a GitLab line whose fold is still being sent does not go to a second chat', async () => {
  const ids = [comment(1, 'gitlab'), comment(2, 'gitlab')]
  await oge(ids)
  capture.worktree = 'repo::/repo'
  const card = await shown()
  const single = db.getInboxItem(ids[1])!
  let second: Promise<unknown> | undefined
  capture.checkpoint = (phase) => {
    if (phase === 'launch') {
      second = send(single, 'c2')
    }
  }
  try {
    await call('hqIntake:prepareStart', 'repo::/repo', promptOf(card), chosenOf(card))
  } finally {
    capture.checkpoint = () => {}
  }
  expect(await second).toMatchObject({ ok: false, intakeStatus: 'pending' })
  expect(capture.sessions).toEqual(['new'])
})

it("OGE's chat that closed after the card was shown gets nothing, the owner's own pick does", async () => {
  await oge([add(1)])
  const card = await shown()
  closeChat()
  expect(await send(card)).toEqual({ ok: false, reason: 'gone' })
  expect(capture.sessions).toEqual([])
  expect(open()).toEqual([card.id])
  expect(await send(card, 'c1', { note: '' })).toMatchObject({ ok: true })
  expect(capture.sessions).toEqual(['c1'])
})

it('a closed chat the old router named itself still takes the card', async () => {
  await oge([add(1, { route: { ...oldRoute, target: 'c1' } })])
  closeChat()
  expect(await send(await shown())).toMatchObject({ ok: true })
  expect(capture.sessions).toEqual(['c1'])
})

it.each([
  ['Slack', slackRows, () => slackKept],
  ['ClickUp', () => [comment(1, 'clickup'), comment(2, 'clickup')], () => linkOf(1, 'clickup')],
  ['GitLab', () => [comment(1, 'gitlab'), comment(2, 'gitlab')], () => linkOf(1, 'gitlab')]
])(
  'a line cut from the queued draft stays open, the one it carried closes: %s',
  async (_, rows, kept) => {
    const ids = rows()
    await oge(ids)
    const card = await shown()
    capture.sent = null
    capture.settlement = 'pending'
    expect(await send(card)).toMatchObject({ intakeStatus: 'pending' })
    capture.settlement = 'accepted'
    capture.drainedText = kept()
    const checks: Partial<HqIntakeSelection> = card.refId!.includes('gitlab') ? {} : { check: true }
    try {
      expect(await send(card, 'c1', checks)).toMatchObject({ ok: true })
      await close(card, 'sent', 'c1')
      expect(ids.map(actionOf)).toEqual(['sent', null])
      capture.drainedText = null
      capture.sent = 'accepted'
      const left = (await commands.pulseReadInbox(false)).find((item) => item.id === ids[1])!
      expect(await send(left, 'c2')).toMatchObject({ ok: true })
    } finally {
      capture.drainedText = null
    }
    expect(capture.sessions.at(-1)).toBe('c2')
  }
)

it.each(['gitlab', 'clickup'] as const)(
  'a draft whose words cannot be read closes nothing and is asked about again: %s',
  async (channel) => {
    const ids = [comment(1, channel), comment(2, channel)]
    await oge(ids)
    const card = await shown()
    capture.sent = null
    capture.settlement = 'pending'
    await send(card)
    capture.settlement = 'accepted'
    capture.unreadable = true
    const again = () => send(card, 'c1', channel === 'gitlab' ? {} : { check: true })
    try {
      expect(await again()).toMatchObject({ ok: false, intakeStatus: 'pending' })
      expect(ids.map(actionOf)).toEqual([null, null])
    } finally {
      capture.unreadable = false
    }
    expect(await again()).toMatchObject({ ok: true })
    expect(ids.map(actionOf)).toEqual(['sent', 'sent'])
    expect(new Set(capture.operations.slice(-2)).size).toBe(channel === 'gitlab' ? 1 : 2)
  }
)

it('a line cut from a draft stays open also when it is pressed alone after the switch to Old', async () => {
  const ids = slackRows()
  await oge(ids)
  capture.sent = null
  capture.settlement = 'pending'
  await send(await shown())
  capture.settlement = 'accepted'
  capture.drainedText = slackKept
  setEngine('orca')
  await watch.check()
  const row = (n: number) => db.getInboxItem(ids[n])!
  try {
    expect(await send(row(1), 'c1', { check: true })).toMatchObject({ intakeStatus: 'rejected' })
    expect(await send(row(0), 'c1', { check: true })).toMatchObject({ ok: true })
  } finally {
    capture.drainedText = null
  }
  expect(ids.map(actionOf)).toEqual(['sent', null])
})

it.each([
  ['the chat got it: not sent again', `look at ${linkOf(2, 'gitlab')}`, false, [null, 'sent']],
  ['the owner cut it: goes on its own', 'only my words', true, [null, null]]
])('a GitLab line of an edited draft pressed alone, %s', async (_, drained, goes, actions) => {
  const ids = [comment(1, 'gitlab'), comment(2, 'gitlab')]
  await oge(ids)
  capture.sent = null
  capture.settlement = 'pending'
  expect(await send(await shown())).toMatchObject({ intakeStatus: 'pending' })
  capture.settlement = 'accepted'
  capture.drainedText = drained
  try {
    expect(await send(db.getInboxItem(ids[1])!, 'c2')).toMatchObject({ ok: goes })
  } finally {
    capture.drainedText = null
  }
  expect(capture.sessions.includes('c2')).toBe(goes)
  expect(ids.map(actionOf)).toEqual(actions)
})

it('one request handled alone after the switch to Old leaves the other in Notes', async () => {
  for (const first of [0, 1]) {
    setEngine('oge')
    const ids = [add(1 + first * 10), add(2 + first * 10)]
    await oge(ids)
    await later(await shown())
    setEngine('orca')
    await watch.check()
    const notes = () => db.listWaitings({ status: 'open' })
    expect(notes()).toHaveLength(1)
    await close(db.getInboxItem(ids[first])!, 'skipped')
    expect(notes()).toHaveLength(1)
    await close(db.getInboxItem(ids[1 - first])!, 'skipped')
    expect(notes()).toEqual([])
  }
})

it.each([true, false])(
  'a card lines joined closes only for a press that names its words (OGE on: %s)',
  async (on) => {
    const part = { at: 1, length: 9, links: [], files: [], permalink: null }
    const id = add(1, {
      text: 'message 1\nmessage 2',
      more: ['1800000002.000100'],
      dmParts: [
        { ...part, ts: '1800000001.000100' },
        { ...part, ts: '1800000002.000100', joined: true }
      ]
    })
    const plain = add(9, { channel: 'D9' })
    if (on) {
      await oge([id])
    }
    const without = (item: string, action: string) =>
      call('hqIntake:close', item, action, 'Handled', null)
    await expect(async () => without(id, 'skipped')).rejects.toThrow(/changed/)
    expect(() => commands.pulseMarkSeenInboxDone(id, 'done')).toThrow(/changed/)
    expect(db.getInboxItem(id)?.doneAt).toBeNull()
    await without(plain, 'skipped')
    expect(actionOf(plain)).toBe('skipped')
    // The cancel of a sent card names no words by design: it gets past the guard to its own check.
    await expect(async () => without(id, 'cancelled')).rejects.toThrow(/router sent/)
  }
)
