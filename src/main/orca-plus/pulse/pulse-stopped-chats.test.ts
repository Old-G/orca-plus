import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentFinishedBellItem } from '../../../shared/pulse-bell'
import { overviewStatus } from '../../../shared/hq-overview'
import { withOpenChats } from '../../../shared/hq-headquarters-chats'
import {
  LastAnswers,
  OwnerWroteIn,
  stoppedLines,
  type StoppedLineSources,
  withStoppedLines
} from '../../hq-today/hq-stopped-lines'
import { PulseCore } from './pulse-core'
import { addInboxItem, markInboxDone } from './pulse-inbox'
import { recordJournal } from './pulse-journal'
import { markStoppedLineSeen, stoppedChats, stoppedWorks } from './pulse-stopped-chats'

const MIN = 60_000
const T0 = 1_800_000_000_000
let now = T0
let core: PulseCore
beforeEach(() => {
  now = T0
  spoken.clear()
  core = new PulseCore(':memory:', { now: () => now })
})
afterEach(() => core.close())

function chat(id: string, parent: string | null = null) {
  core.db
    .prepare(`INSERT INTO sessions (session_id,address,project,workspace,worktree_id,state,opened_at,last_activity_at,parent_session_id)
      VALUES (?,?,'store','work','wt','done',?,?,?)`)
    .run(id, `store/${id}`, now, now, parent)
}
function finish(id: string, said = 'Report is ready') {
  return addInboxItem(
    core,
    agentFinishedBellItem({
      paneKey: `structured-agent-session-${id}:405b935c-ecfb-4cd2-aec3-fbcf2551af73`,
      worktreeId: 'wt',
      agentLabel: 'Claude',
      place: 'store',
      sessionTitle: `Title ${id}`,
      lastMessage: said
    })
  ).record.id
}
function close(id: string) {
  recordJournal(core, [
    {
      at: now,
      workspace: 'work',
      kind: 'session.close',
      source: 'hq-sessions',
      sessionId: id,
      project: 'store',
      personId: null,
      replyTo: null,
      address: `store/${id}`,
      title: 'Closed to History',
      needs: 'nobody',
      status: 'done',
      refKind: 'session',
      refId: id,
      dedupeKey: `session.close:${id}:${now}`
    }
  ])
  core.db.prepare("UPDATE sessions SET state='closed',closed_at=? WHERE session_id=?").run(now, id)
}
const role = (id: string, name: string) =>
  core.db.prepare('INSERT INTO chat_roles (session_id,role,at) VALUES (?,?,1)').run(id, name)
const spoken = new Map<string, { text: string; at: number }>()
/** The chat's last real answer, as its journal keeps it. */
const say = (id: string, text: string, at = now) => spoken.set(id, { text, at })
const sources = (over: Partial<StoppedLineSources> = {}): StoppedLineSources => ({
  owner: new OwnerWroteIn(async (ids) => new Set(ids)),
  answers: new LastAnswers(async () => spoken),
  cameAt: () => undefined,
  lastTurn: () => undefined,
  screen: 'board',
  ...over
})
const shown = (over: Partial<StoppedLineSources> = {}) =>
  stoppedLines(stoppedChats(core, null, now, ['checks', 'waits']), sources(over), now)
const lines = async (typed: string[], cameAt: (id: string) => number | undefined = () => 0) =>
  (
    await shown({
      owner: new OwnerWroteIn(async (ids) => new Set(ids.filter((id) => typed.includes(id)))),
      cameAt
    })
  ).map((line) => [line.sessionId, line.closed, line.text])
const kinds = async (over: Partial<StoppedLineSources> = {}) =>
  (await shown(over)).map((line) => [line.sessionId, line.kind])

it('a closed chat the owner wrote in leaves one line in HQ', async () => {
  chat('a')
  const item = finish('a')
  now += 5_000
  close('a')
  // The tab's own close reads the notice off; that is not the owner looking.
  now += 500
  markInboxDone(core, item, 'seen')
  expect(await lines(['a'])).toEqual([['a', true, 'Report is ready']])
  expect(await lines(['a'], () => now)).toEqual([])

  const snapshot = withStoppedLines({ room: null, cards: [] }, await shown())
  expect(snapshot.cards.map((card) => [card.workId, overviewStatus(card)])).toEqual([
    ['chat:a', 'stopped']
  ])
  const open = { session: 'a', title: 'a', project: 'store', at: 1, needsOwner: false, lead: false }
  expect(
    withOpenChats(snapshot, [{ ...open, group: 'done' }]).map((card) => overviewStatus(card))
  ).toEqual(['quiet'])
})

it('a worker the owner never wrote to leaves no line', async () => {
  chat('worker')
  finish('worker')
  close('worker')
  expect(await lines([])).toEqual([])
  role('worker', 'worker')
  expect(await lines(['worker'])).toEqual([])
})

it('a chat that stopped waits half an hour, and looking at it or closing it by hand clears it', async () => {
  chat('a')
  const item = finish('a')
  now += 29 * MIN
  expect(await lines(['a'])).toEqual([])
  now += MIN
  expect(await lines(['a'])).toEqual([['a', false, 'Report is ready']])
  core.db
    .prepare("UPDATE sessions SET state='working',last_activity_at=? WHERE session_id='a'")
    .run(now)
  expect(await lines(['a'])).toEqual([])
  core.db.prepare("UPDATE sessions SET state='closed',closed_at=1 WHERE session_id='a'").run()
  expect(await lines(['a'])).toEqual([])
  core.db.prepare("UPDATE sessions SET state='done',closed_at=NULL WHERE session_id='a'").run()
  markInboxDone(core, item, 'seen')
  expect(await lines(['a'])).toEqual([])
  now += MIN
  close('a')
  expect(await lines(['a'])).toEqual([])
})

it('a chat closed after more work than its last notice tells still leaves its line', async () => {
  chat('a')
  const item = finish('a')
  now += MIN
  markInboxDone(core, item, 'gone')
  now += 40 * MIN
  expect(await kinds({ lastTurn: () => ({ state: 'open', at: now }) })).toEqual([])
  close('a')
  expect(await lines(['a'])).toEqual([['a', true, 'Report is ready']])
})

it('a chat closed long after its last answer still leaves one line in HQ', async () => {
  chat('a')
  const first = finish('a', 'First answer')
  now += MIN
  markInboxDone(core, first, 'gone')
  finish('a')
  chat('seen')
  const seen = finish('seen')
  chat('back')
  finish('back')
  now += 48 * 60 * MIN
  markInboxDone(core, seen, 'seen')
  now += MIN
  expect(await lines(['a', 'seen', 'back'])).toEqual([])
  close('a')
  close('seen')
  close('back')
  core.db.prepare("UPDATE sessions SET state='done',closed_at=NULL WHERE session_id='back'").run()
  expect(await lines(['a', 'seen', 'back'])).toEqual([['a', true, 'Report is ready']])
  now += 23 * 60 * MIN
  expect(await lines(['a'])).toHaveLength(1)
  markStoppedLineSeen(core, 'a')
  expect(await lines(['a'])).toEqual([])
})

it('opening the line clears it, and closing the chat after that adds no second one', async () => {
  chat('a')
  finish('a')
  now += 31 * MIN
  expect(await lines(['a'])).toHaveLength(1)
  markStoppedLineSeen(core, 'a')
  expect(await lines(['a'])).toEqual([])
  now += MIN
  close('a')
  expect(await lines(['a'])).toEqual([])
  chat('b')
  finish('b')
  close('b')
  now += MIN
  expect(await lines(['b'])).toHaveLength(1)
  markStoppedLineSeen(core, 'b')
  expect(await lines(['b'])).toEqual([])
})

it('keeps the walk for ten seconds, and drops it the moment a line is opened', () => {
  const works = stoppedWorks(() => core)
  const ids = (room: string | null) =>
    works.stopped(room, now).map((line) => line.session.sessionId)
  expect(ids(null)).toEqual([])
  chat('a')
  finish('a')
  close('a')
  expect(ids(null)).toEqual([])
  expect(ids('work')).toEqual(['a'])
  now += 10_000
  expect(ids(null)).toEqual(['a'])
  works.stoppedSeen('a')
  expect([ids(null), ids('work')]).toEqual([[], []])
})

it('an old chat never written closed does not hold its lead back', async () => {
  chat('w1')
  core.db
    .prepare(
      "INSERT INTO chat_links (session_id,parent_session_id,via,at) VALUES ('w1','lead','launch',1)"
    )
    .run()
  now += 25 * 60 * MIN
  chat('lead')
  role('lead', 'lead')
  finish('lead')
  now += 30 * MIN
  expect(await lines(['lead'])).toEqual([['lead', false, 'Report is ready']])
})

it('one work leaves one line: its last chat, found by what the owner wrote in an earlier one', async () => {
  chat('a')
  finish('a')
  close('a')
  chat('b', 'a')
  expect(await lines(['a'])).toEqual([])
  now += MIN
  finish('b', 'Second part done')
  close('b')
  expect(await lines(['a'])).toEqual([['b', true, 'Second part done']])
})

it('a lead with a live worker is still at work', async () => {
  chat('lead')
  role('lead', 'lead')
  finish('lead')
  now += 40 * MIN
  chat('w1')
  role('w1', 'worker')
  core.db
    .prepare(
      "INSERT INTO chat_links (session_id,parent_session_id,via,at) VALUES ('w1','lead','launch',1)"
    )
    .run()
  expect(await lines(['lead'])).toEqual([])
  close('w1')
  expect(await lines(['lead'])).toEqual([['lead', false, 'Report is ready']])
})

it('reads who wrote in a chat once, and again only after a new reply', async () => {
  const asked: string[][] = []
  const wrote = new OwnerWroteIn(async (ids) => {
    asked.push([...ids])
    return new Set(ids.filter((id) => id === 'mine'))
  })
  await wrote.read(['mine', 'other'], 10, 20)
  await wrote.read(['mine', 'other'], 25, 30)
  await wrote.read(['other'], 10, 30)
  await wrote.read(['other'], 25, 40)
  expect(asked).toEqual([['mine', 'other'], ['other']])
})

it('a line carries the whole last answer, read once, and the notice words when the journal has none', async () => {
  chat('a')
  chat('b')
  finish('a', 'Report is')
  finish('b', 'Notice words')
  close('a')
  close('b')
  const asked: string[][] = []
  const answers = new LastAnswers(async (ids) => {
    asked.push([...ids].toSorted())
    return new Map([['a', { text: 'Report is ready.\n\n**Tickets** match the till.', at: now }]])
  })
  const texts = async () =>
    Object.fromEntries((await shown({ answers })).map((line) => [line.sessionId, line.text]))
  const whole = { a: 'Report is ready.\nTickets match the till.', b: 'Notice words' }
  expect(await texts()).toEqual(whole)
  expect(await texts()).toEqual(whole)
  expect(asked).toEqual([['a', 'b']])
})

const clock = (ms: number): string => {
  const time = new Date(ms)
  return [time.getHours(), time.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':')
}

it('a chat that waits speaks again half an hour after each look; one that can close does not', async () => {
  chat('a')
  chat('b')
  const items = [finish('a'), finish('b')]
  say('a', "Built.\nDon't close: waiting for Ann")
  say('b', 'Built.\nЧат можно закрывать')
  now += 31 * MIN
  expect(await kinds()).toHaveLength(2)
  items.forEach((item) => markInboxDone(core, item, 'seen'))
  now += 29 * MIN
  expect(await kinds()).toEqual([])
  now += MIN
  expect(await kinds()).toEqual([['a', 'quiet']])
  markStoppedLineSeen(core, 'a')
  expect(await kinds()).toEqual([])
  now += 30 * MIN
  expect(await kinds()).toEqual([['a', 'quiet']])
  // He is looking at it now.
  expect(await kinds({ cameAt: () => now })).toEqual([])
})

it('a passed check shows at once, for a lead with a live worker too, however long the answer', async () => {
  chat('lead')
  role('lead', 'lead')
  chat('w1')
  role('w1', 'worker')
  core.db
    .prepare(
      "INSERT INTO chat_links (session_id,parent_session_id,via,at) VALUES ('w1','lead','launch',1)"
    )
    .run()
  finish('lead')
  say('lead', `${'word '.repeat(2_000)}\nDon't close: will check at ${clock(now + 5 * MIN)}`)
  now += 4 * MIN
  expect(await kinds()).toEqual([])
  now += 2 * MIN
  expect(await kinds()).toEqual([['lead', 'overdue']])
  expect((await shown())[0].text).toHaveLength(8_000)
})

it('Headquarters tells a waiting chat once and never again, a passed check each time', async () => {
  const hq = { screen: 'headquarters' } as const
  for (const id of ['waits', 'checks', 'worker']) {
    chat(id)
    say(id, "Don't close: waiting for Ann")
  }
  role('worker', 'worker')
  say('checks', `Don't close: will check at ${clock(now + 40 * MIN)}`)
  const items = ['waits', 'checks', 'worker'].map((id) => finish(id))
  now += 31 * MIN
  expect((await kinds(hq)).toSorted()).toEqual([
    ['checks', 'quiet'],
    ['waits', 'quiet']
  ])
  expect(await kinds()).toHaveLength(3)
  items.forEach((item) => markInboxDone(core, item, 'seen'))
  now += 31 * MIN
  expect(await kinds(hq)).toEqual([['checks', 'overdue']])
  expect(await kinds()).toHaveLength(3)
})

it('an open worker has a line only when the owner wrote in it, and none while it works', async () => {
  chat('worker')
  role('worker', 'worker')
  finish('worker')
  now += 31 * MIN
  expect(await lines(['worker'])).toEqual([['worker', false, 'Report is ready']])
  expect(await lines([])).toEqual([])
  // The sessions table still says «done» when a chat starts another turn.
  expect(await kinds({ lastTurn: () => ({ state: 'open', at: now }) })).toEqual([])
})

it('a failed read of the answers keeps the lines, and the next one reads again', async () => {
  chat('a')
  finish('a')
  now += 31 * MIN
  let fails = true
  const answers = new LastAnswers(async () => {
    if (fails) {
      throw new Error('busy')
    }
    return new Map([['a', { text: 'Whole answer', at: T0 }]])
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  expect((await shown({ answers })).map((line) => line.text)).toEqual(['Report is ready'])
  fails = false
  expect((await shown({ answers })).map((line) => line.text)).toEqual(['Whole answer'])
  expect(warn).toHaveBeenCalledTimes(1)
  // Another turn ended, and its read fails: the answer read before stands.
  fails = true
  const lastTurn = settled(now - 2 * MIN)
  expect((await shown({ answers, lastTurn })).map((line) => line.text)).toEqual(['Whole answer'])
  warn.mockRestore()
})

it('opening the answer from its notice is a look too: a check it promised still speaks', async () => {
  chat('a')
  const item = finish('a')
  say('a', `Don't close: will check at ${clock(now + 40 * MIN)}`)
  now += MIN
  markInboxDone(core, item, 'open')
  now += 38 * MIN
  expect(await kinds()).toEqual([['a', 'quiet']])
  now += 3 * MIN
  expect(await kinds()).toEqual([['a', 'overdue']])
})

it('a check promised for days ahead is still caught, and nothing else of so old a chat is told', async () => {
  chat('checks')
  chat('waits')
  finish('checks')
  finish('waits')
  const day = new Date(now + 40 * 24 * 60 * MIN)
  const date = [day.getDate(), day.getMonth() + 1].map((part) => String(part).padStart(2, '0'))
  say('checks', `Don't close: will check ${date.join('.')} at ${clock(day.getTime())}`)
  say('waits', "Don't close: waiting for Ann")
  now += 20 * 24 * 60 * MIN
  expect(await kinds()).toEqual([])
  now = day.getTime() + 2 * MIN
  expect(await kinds()).toEqual([['checks', 'overdue']])
  expect(await kinds({ screen: 'headquarters' })).toEqual([['checks', 'overdue']])
  now += 24 * 60 * MIN
  expect(await kinds()).toEqual([])
})

it('a check done in a turn that rang no notice is not called missed', async () => {
  chat('a')
  const item = finish('a')
  say('a', `Don't close: will check at ${clock(now + 10 * MIN)}`)
  const over = { answers: new LastAnswers(async () => spoken) }
  now += 5 * MIN
  markInboxDone(core, item, 'open')
  expect(await kinds(over)).toEqual([])
  const checkedAt = now + 5 * MIN
  say('a', "Checked, it is live.\nDon't close: waiting for Ann", checkedAt)
  now += 7 * MIN
  const lastTurn = () => ({ state: 'settled' as const, at: checkedAt })
  expect(await kinds({ ...over, lastTurn })).toEqual([])
  now = checkedAt + 30 * MIN
  expect(await kinds({ ...over, lastTurn })).toEqual([['a', 'quiet']])
  // The look was at the answer before this one, so Headquarters tells it too.
  expect(await kinds({ ...over, lastTurn, screen: 'headquarters' })).toEqual([['a', 'quiet']])
})

const settled = (at: number) => () => ({ state: 'settled' as const, at })

it('a turn that left no answer changes neither the words nor their time, whatever became of the notice', async () => {
  for (const action of ['seen', 'gone', null] as const) {
    const id = `cut-${action}`
    chat(id)
    const item = finish(id)
    say(id, `Don't close: will check at ${clock(now + 20 * MIN)}`)
    now += MIN
    if (action) {
      markInboxDone(core, item, action)
    }
    now += 9 * MIN
    // Cut off before the promised time: the promise stands.
    const cut = settled(now)
    now += 2 * MIN
    expect(await kinds({ lastTurn: cut })).toEqual([])
    now += 10 * MIN
    // The check's own turn runs, then is cut off too: the line comes back.
    expect(await kinds({ lastTurn: () => ({ state: 'open', at: now }) })).toEqual([])
    const late = settled(now)
    now += 2 * MIN
    expect(await kinds({ lastTurn: late })).toEqual([[id, 'overdue']])
    close(id)
    markStoppedLineSeen(core, id)
  }
})

it('a chat whose cut turn left the sessions table at \u00abworking\u00bb still waits', async () => {
  chat('a')
  markInboxDone(core, finish('a'), 'gone')
  say('a', "Don't close: waiting for Ann")
  core.db.prepare("UPDATE sessions SET state='working' WHERE session_id='a'").run()
  const cut = settled(now + 20 * MIN)
  now += 31 * MIN
  expect(await kinds()).toEqual([])
  // Half an hour from the answer, not from the cut; a notice taken off by the work is not his look.
  for (const screen of ['board', 'headquarters'] as const) {
    expect(await kinds({ lastTurn: cut, screen })).toEqual([['a', 'quiet']])
  }
})

it('\u00abtomorrow at 10:00\u00bb stays the day it meant when later turns leave no answer', async () => {
  chat('checks')
  markInboxDone(core, finish('checks'), 'seen')
  const morning = new Date(now)
  morning.setDate(morning.getDate() + 1)
  morning.setHours(10, 0, 0, 0)
  say('checks', "Don't close: will check tomorrow at 10:00")
  now = morning.getTime() - 60 * MIN
  const cut = settled(now)
  now += 30 * MIN
  expect(await kinds({ lastTurn: cut })).not.toContainEqual(['checks', 'overdue'])
  now = morning.getTime() + 2 * MIN
  expect(await kinds({ lastTurn: cut })).toEqual([['checks', 'overdue']])
})

it('a new answer without a promise takes the old one off, with no notice of its own', async () => {
  chat('a')
  markInboxDone(core, finish('a'), 'gone')
  say('a', `Don't close: will check at ${clock(now + 10 * MIN)}`)
  const answers = new LastAnswers(async () => spoken)
  now += 12 * MIN
  expect(await kinds({ answers })).toEqual([['a', 'overdue']])
  say('a', 'Checked, it is live.')
  const lastTurn = settled(now)
  now += 2 * MIN
  expect(await kinds({ answers, lastTurn })).toEqual([])
})

it('an open tab needs no notice at all to have its line', async () => {
  chat('waits')
  chat('checks')
  say('waits', "Don't close: waiting for Ann")
  now += 31 * MIN
  expect(await kinds({ lastTurn: settled(T0) })).toEqual([['waits', 'quiet']])
})

it('a chat closed by Orca and opened again keeps the check it promised', async () => {
  chat('checks')
  finish('checks')
  now += 48 * 60 * MIN
  say('checks', `Don't close: will check at ${clock(now + 10 * MIN)}`)
  close('checks')
  core.db.prepare("UPDATE sessions SET state='done',closed_at=NULL WHERE session_id='checks'").run()
  now += 12 * MIN
  expect(await kinds()).toEqual([['checks', 'overdue']])
})

it('a full cache forgets other chats, not the ones it is asked for', async () => {
  const answers = new LastAnswers(async () => spoken)
  for (let i = 0; i < 501; i++) {
    chat(`c${i}`)
    finish(`c${i}`)
    say(`c${i}`, "Don't close: waiting for Ann")
  }
  now += 31 * MIN
  const waiting = async (over: Partial<StoppedLineSources>) =>
    (await shown(over)).filter((line) => line.said.waitsFor === 'waiting for Ann')
  expect(await waiting({ answers })).toHaveLength(501)
  const lastTurn = (id: string) => (id === 'c0' ? { state: 'settled', at: T0 + 1 } : undefined)
  expect(await waiting({ answers, lastTurn })).toHaveLength(501)
})
