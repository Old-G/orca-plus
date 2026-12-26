// Custom build (P9): the owner's own chat must stay one card through handoffs and its close until his Done,
// and nobody else's chat may become one.
import { afterEach, expect, it } from 'vitest'
import type { HqJournalInput, HqSessionInput } from '../../../shared/hq-journal'
import { buildHqProgress } from '../../../shared/hq-progress-build'
import { HQ_PROGRESS_KEEPS_SINCE as SINCE } from '../../../shared/hq-work-done'
import { ownerOpenedOf, OwnerOpenedChats } from '../../hq-sessions/hq-owner-opened'
import { linkChat, setChatRole } from './pulse-chat-links'
import { PulseCore } from './pulse-core'
import { recordJournal } from './pulse-journal'
import { noteSessions } from './pulse-sessions'
import { setTaskLock } from './pulse-task-locks'
import { acceptWork, returnWork } from './pulse-work-done'
import { pulseWorkStages } from './pulse-work-stages'

const cores: PulseCore[] = []
afterEach(() => cores.splice(0).forEach((core) => core.close()))

function setup() {
  let now = SINCE + 1000
  const core = new PulseCore(':memory:', { now: () => (now += 1) })
  cores.push(core)
  const stages = pulseWorkStages(() => core)
  const chat = (sessionId: string, more: Partial<HqSessionInput> = {}): void => {
    const seen: HqSessionInput = {
      sessionId,
      state: 'done',
      at: (now += 1),
      address: null,
      agent: null,
      worktreeId: 'web::/w',
      workspace: 'w',
      project: 'web',
      contextPct: null,
      parentSessionId: null,
      taskRef: null,
      ...more
    }
    noteSessions(core, [seen])
  }
  const handoff = (next: string, from: string): void => {
    const row: HqJournalInput = {
      kind: 'session.handoff',
      at: (now += 1),
      workspace: 'w',
      project: null,
      address: null,
      sessionId: next,
      personId: null,
      title: 'handoff',
      needs: 'nobody',
      replyTo: null,
      refKind: 'session',
      refId: from,
      source: 'test',
      dedupeKey: `handoff:${next}`
    }
    recordJournal(core, [row])
  }
  const record = (
    sessionId: string,
    stage: 'doing' | 'works' = 'doing',
    report: string | null = null
  ) =>
    stages.append({
      work: `chat:${sessionId}`,
      task: '',
      stage,
      by: 'agent',
      sessionId,
      at: (now += 1),
      evidence: stage === 'works' ? 'opened the live page' : null,
      partial: null,
      report,
      ask: null,
      note: null
    })
  const starts = () => stages.chatStarts().map(({ sessionId }) => sessionId)
  const own = () => stages.ownChats(starts(), stages.works(), (id) => `Name of ${id}`)
  const screen = () =>
    buildHqProgress({
      works: stages.works(),
      stages: stages.states(),
      chats: [],
      ownChats: own(),
      projects: [{ id: 'web', displayName: 'web', path: '/repos/web' }],
      now
    })
  return { core, chat, handoff, record, starts, own, screen }
}

it('starts only with a chat since the boundary that no chat launched and that continues none', () => {
  const { core, chat, handoff, starts } = setup()
  chat('old', { at: SINCE - 1 })
  chat('old')
  chat('his')
  chat('worker')
  linkChat(core, { sessionId: 'worker', parentSessionId: 'his', via: 'launch', at: SINCE + 1 })
  chat('fork', { parentSessionId: 'his' })
  chat('next')
  handoff('next', 'his')
  chat('next-of-old')
  handoff('next-of-old', 'old')
  expect(starts()).toEqual(['his'])
})

it('handoffs are one card: Done holds through the next one, and the close before it folds', () => {
  const { core, chat, handoff, record, screen } = setup()
  chat('one')
  record('one')
  chat('one', { state: 'closed' })
  chat('two')
  handoff('two', 'one')
  const [open] = screen().projects[0].tasks
  expect(open).toMatchObject({ key: 'chat:one', chat: 'two', title: 'Name of two', stage: 'doing' })
  expect(screen().projects[0].tasks).toHaveLength(1)
  chat('two', { state: 'closed' })
  expect(screen().projects[0].tasks).toEqual([])
  const [line] = screen().projects[0].closed
  expect(line).toMatchObject({ title: null, tasks: [{ key: 'chat:one' }] })
  acceptWork(core, [line.tasks[0].press])
  chat('three')
  handoff('three', 'two')
  expect(screen().projects).toEqual([])
  const [accepted] = screen().accepted
  expect(accepted.tasks).toMatchObject([{ key: 'chat:one', title: 'Name of three' }])
  returnWork(
    core,
    accepted.tasks.flatMap(({ press }) => press.seen ?? [])
  )
  expect(screen().projects[0].tasks).toMatchObject([{ key: 'chat:one', stage: 'doing' }])
})

it('a record of a later chat, made before the handoff was known, is the same card', () => {
  const { chat, handoff, record, screen } = setup()
  chat('one')
  chat('two')
  record('one')
  record('two')
  handoff('two', 'one')
  expect(screen().projects[0].tasks).toHaveLength(1)
})

it('his Done holds when the next chat recorded «works» before its handoff was known', () => {
  const { core, chat, handoff, record, screen } = setup()
  chat('one')
  record('one')
  acceptWork(core, [screen().projects[0].tasks[0].press])
  chat('two')
  record('two', 'works', 'r.md')
  handoff('two', 'one')
  expect(screen().projects).toEqual([])
  const [{ press }] = screen().accepted[0].tasks
  expect(press.work).toBe('chat:one')
  returnWork(core, [press.seen!])
  expect(screen().projects[0].tasks).toMatchObject([{ key: 'chat:one', stage: 'works' }])
  acceptWork(core, [screen().projects[0].tasks[0].press])
  record('two', 'doing')
  expect(screen().projects[0].tasks).toMatchObject([{ stage: 'doing', report: 'r.md' }])
})

it('Accepted opens the report he accepted, not one the next chat recorded before its handoff', () => {
  const { core, chat, handoff, record, screen } = setup()
  chat('one')
  record('one', 'works', 'seen.md')
  acceptWork(core, [screen().projects[0].tasks[0].press])
  chat('two')
  record('two', 'works', 'later.md')
  handoff('two', 'one')
  expect(screen().accepted[0].tasks).toMatchObject([{ report: 'seen.md' }])
})

it('a report after his Done waits for him, also when the next record does not name it again', () => {
  const { core, chat, handoff, record, screen } = setup()
  chat('one')
  record('one', 'works', 'seen.md')
  acceptWork(core, [screen().projects[0].tasks[0].press])
  record('one')
  chat('two')
  record('two', 'works', 'new.md')
  handoff('two', 'one')
  record('one', 'works')
  setTaskLock(core, { plan: 'refunds', row: 'T1', sessionId: 'two', at: SINCE + 1 })
  expect(screen().projects[0].tasks).toMatchObject([{ group: 'owner', report: 'new.md' }])
})

it('a report recorded for the chat itself waits for him also after the chat took a row', () => {
  const { core, chat, record, screen } = setup()
  chat('one')
  record('one', 'works', 'r.md')
  setTaskLock(core, { plan: 'refunds', row: 'T1', sessionId: 'one', at: SINCE + 1 })
  const [task] = screen().projects[0].tasks
  expect(task).toMatchObject({ key: 'chat:one', report: 'r.md', group: 'owner' })
  acceptWork(core, [task.press])
  expect(screen().projects).toEqual([])
})

it('a chat of a plan has no card of its own, whichever of its handoffs took the row or the role', () => {
  const { core, chat, handoff, record, own, screen } = setup()
  chat('one')
  record('one')
  chat('two')
  handoff('two', 'one')
  chat('lead')
  expect(own().map(({ planned }) => planned)).toEqual([false, false])
  setTaskLock(core, { plan: 'refunds', row: 'T1', sessionId: 'two', at: SINCE + 1 })
  setChatRole(core, { sessionId: 'lead', role: 'lead', at: SINCE + 1 })
  expect(own().map(({ planned }) => planned)).toEqual([true, true])
  expect(screen().projects).toEqual([])
})

it('reads who typed first once for his chat, and again for another only after it moved', async () => {
  const typed = new Set<string>()
  const read: string[][] = []
  const chats = new OwnerOpenedChats()
  const sources = {
    openedBy: () => new Map([['bot', false]]),
    typedFirst: async (ids: readonly string[]) => {
      read.push([...ids])
      return new Set(ids.filter((id) => typed.has(id)))
    }
  }
  const at = (lastActivityAt: number) =>
    ['his', 'empty', 'bot'].map((sessionId) => ({ sessionId, lastActivityAt }))
  typed.add('his').add('bot')
  expect(await chats.of(at(1), sources)).toEqual(['his'])
  typed.add('empty')
  expect(await chats.of(at(1), sources)).toEqual(['his'])
  expect(await chats.of(at(2), sources)).toEqual(['his', 'empty'])
  expect(read).toEqual([['his', 'empty'], ['empty']])
  expect(await ownerOpenedOf(['bot'], sources)).toEqual(new Set())
})
