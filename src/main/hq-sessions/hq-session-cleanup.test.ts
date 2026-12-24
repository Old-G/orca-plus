/* eslint-disable max-lines -- Why: custom build (T15): the close rules and their recheck share one sweep harness */
// Custom build (hq-dispatcher-cleanup A5, hq-cold-handoff L3, 28.11): which chats the sweep closes by
// itself, and when a message to a quiet, full chat starts a new chat instead.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HQ_JOURNAL_KIND, type HqJournalInput } from '../../shared/hq-journal'
import type { HqDispatcherCleanupMode, HqLiveSession } from '../../shared/hq-sessions'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { hqPlanLeadRefsOf, type HqPlanLeadRef } from '../hq-journal/hq-lead-plan-line'
import { decideHqColdChat } from './hq-cold-chat'
import { decideHqChatCleanup, hqKeepsOpen, hqSaysCanClose } from './hq-session-cleanup'
import { createHqSessions, type HqSessionsService } from './hq-sessions'

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = new Date(2026, 10, 28, 15, 0).getTime()

function chat(sessionId: string, over: Partial<HqLiveSession> = {}): HqLiveSession {
  return {
    sessionId,
    address: `acme-api/${sessionId}`,
    project: 'acme-api',
    workspace: 'acme',
    worktreeId: 'r-api::/w/api',
    name: sessionId,
    state: 'done',
    midTurn: false,
    lastActivityAt: T0 - 3 * HOUR,
    contextPct: 20,
    ownerAt: null,
    onScreen: false,
    tabOpen: true,
    role: 'worker',
    ...over
  }
}

function report(sessionId: string, at: number): HqJournalInput {
  return {
    workspace: 'acme',
    kind: HQ_JOURNAL_KIND.chatReport,
    at,
    project: 'acme-api',
    address: `acme-api/${sessionId}`,
    sessionId,
    personId: null,
    title: `DONE ${sessionId}`,
    body: 'Done',
    needs: 'nobody',
    status: 'done',
    replyTo: null,
    refKind: 'session',
    refId: sessionId,
    source: 'chat-report',
    dedupeKey: `chat-report:${sessionId}:${at}`
  }
}

describe('decideHqChatCleanup (A5)', () => {
  const launched =
    (at = T0 - 4 * HOUR) =>
    () => ({ by: 'claude_lead', at })
  const base = {
    onRow: new Set<string>(),
    launch: launched(),
    hasReport: () => true,
    now: T0
  }
  const ids = (input: Parameters<typeof decideHqChatCleanup>[0]) =>
    decideHqChatCleanup(input).map((action) => `${action.sessionId}:${action.reason}`)

  // Owner 19.12: a worker wrote «T18 BLOCKED …» and ended «Чат можно закрывать»; it closed before its Lead answered.
  it('BLOCKED / NEEDS DECISION outranks «Чат можно закрывать», for an owner chat and a worker', () => {
    const blocked = 'Сделал часть.\nT18 BLOCKED: нет доступа к GitLab\n\nЧат можно закрывать'
    expect(hqSaysCanClose(blocked)).toBe(false)
    expect(hqSaysCanClose('- **NEEDS DECISION**: катить?\nЧат можно закрывать')).toBe(false)
    expect(hqSaysCanClose('Ретрай снял blocked by CI.\nЧат можно закрывать')).toBe(true)
    const said = (text: string) => () => ({ text, at: T0 - 3 * HOUR })
    const input = (text: string) => ({
      ...base,
      lastSaid: said(text),
      planLeads: [],
      sessions: [chat('owner', { role: null }), chat('worker')],
      launch: (id: string) => (id === 'worker' ? { by: 'claude_lead', at: T0 - 4 * HOUR } : null)
    })
    expect(ids(input(blocked))).toEqual([])
    // The Lead answered, the chat's next turn finished: the ordinary rules close it.
    expect(ids(input('T18 DONE · доступ есть, влил\nЧат можно закрывать'))).toEqual([
      'owner:owner',
      'worker:owner'
    ])
  })

  // Owner 19.12: ~80 finished tabs sat 2–15 days; past 2 quiet days only waiting, coordinating or watched ones stay.
  it('closes a finished chat quiet 2 days whatever held it, keeps waiting, coordinating and watched ones', () => {
    const old = T0 - 3 * 24 * HOUR
    const words: Record<string, string> = {
      blocked: 'T18 BLOCKED: нет доступа\nЧат можно закрывать',
      held: 'Не закрывай: жду ответа Глеба',
      coord: 'Сделано.'
    }
    const sessions = [
      chat('ended', { state: 'closed', lastActivityAt: old }),
      chat('lead', { role: 'lead', lastActivityAt: old }),
      chat('openlead', { role: 'lead', lastActivityAt: old }),
      chat('owner', { role: null, lastActivityAt: old }),
      chat('row', { lastActivityAt: old }),
      chat('young', { role: null, lastActivityAt: T0 - 24 * HOUR }),
      chat('blocked', { lastActivityAt: old }),
      chat('held', { role: null, lastActivityAt: old }),
      chat('read', { lastActivityAt: old, ownerAt: T0 - 10 * MIN }),
      chat('shown', { lastActivityAt: old, onScreen: true }),
      chat('coord', { role: 'lead', lastActivityAt: old }),
      chat('team', { state: 'working', midTurn: true })
    ]
    const planLeads = [
      { file: 'p.md', current: ['acme-api/lead'], was: [], text: '', openRows: false },
      { file: 'q.md', current: ['acme-api/openlead'], was: [], text: '', openRows: true }
    ]
    expect(
      new Set(
        ids({
          ...base,
          onRow: new Set(['row']),
          planLeads,
          reportsHeld: () => false,
          sessions,
          launch: (id) => (id === 'team' ? { by: 'coord', at: T0 - HOUR } : null),
          lastSaid: (id) => ({ text: words[id] ?? 'Готово.', at: old })
        })
      )
    ).toEqual(new Set(['ended:stale', 'lead:stale', 'owner:stale', 'row:stale']))
  })

  it('closes a finished launched chat quiet 2 h with a report, and a parked one at once', () => {
    expect(
      ids({
        ...base,
        sessions: [
          chat('quiet'),
          chat('fresh', { lastActivityAt: T0 - HOUR }),
          chat('parked', { lastActivityAt: T0 - MIN, handedOffTo: 'next' })
        ]
      })
    ).toEqual(['quiet:quiet', 'parked:parked'])
  })

  // Owner 10.12: a chat he read in HQ closed 20 s after its handoff; a shown chat waits for the next sweep.
  it('keeps a handed-off chat while it is shown, and closes it once it is not', () => {
    const parked = { lastActivityAt: T0 - MIN, handedOffTo: 'next' }
    const next = chat('next', { state: 'working', midTurn: true })
    expect(ids({ ...base, sessions: [chat('parked', { ...parked, shown: true }), next] })).toEqual(
      []
    )
    expect(
      ids({ ...base, sessions: [chat('parked', { ...parked, onScreen: true }), next] })
    ).toEqual([])
    expect(ids({ ...base, sessions: [chat('parked', parked), next] })).toEqual(['parked:parked'])
  })

  it('leaves working, waiting, closed, on-screen, owner-read, Lead and plan-row chats', () => {
    expect(
      ids({
        ...base,
        onRow: new Set(['row']),
        sessions: [
          chat('working', { state: 'working', midTurn: true }),
          chat('waiting', { state: 'waiting' }),
          chat('closed', { state: 'closed', tabOpen: false }),
          chat('shown', { onScreen: true }),
          chat('pinned', { pinned: true }),
          chat('answer-unread', { answerUnread: true }),
          chat('read', { ownerAt: T0 - 10 * MIN }),
          chat('lead', { role: 'lead' }),
          chat('row')
        ]
      })
    ).toEqual([])
  })

  it('never closes a chat the owner opened himself unless it is parked', () => {
    expect(
      ids({
        ...base,
        launch: () => null,
        sessions: [chat('mine'), chat('mine-parked', { handedOffTo: 'next' })]
      })
    ).toEqual(['mine-parked:parked'])
  })

  it('owner chat closes after a turn ending «Чат можно закрывать», once its Stop hooks had time (T1)', () => {
    const said: Record<string, { text: string; at: number }> = {
      mine: { text: 'Готово.\n\nЧат можно закрывать', at: T0 - 3 * HOUR },
      fresh: { text: 'Готово.\nЧат можно закрывать', at: T0 - 3_000 },
      keep: { text: 'Не закрывай: жду Bob\nЧат можно закрывать', at: T0 - 3 * HOUR },
      wait: { text: 'Не закрывай: жду Ann', at: T0 - 3 * HOUR },
      old: { text: 'Чат можно закрывать', at: T0 - 5 * HOUR },
      worker: { text: 'Чат можно закрывать', at: T0 - 3 * HOUR },
      shown: { text: 'Чат можно закрывать', at: T0 - 3 * HOUR },
      blocked: { text: 'BLOCKED: need access\nЧат можно закрывать', at: T0 - 3 * HOUR }
    }
    expect(
      ids({
        ...base,
        launch: () => null,
        reportStatus: (id) => (id === 'asked' ? 'waiting' : null),
        lastSaid: (id) => (id === 'asked' ? said.mine : (said[id] ?? null)),
        sessions: [
          chat('mine', { role: null }),
          chat('fresh', { role: null, lastActivityAt: T0 - 3_000 }),
          chat('keep', { role: null }),
          chat('asked', { role: null }),
          chat('wait', { role: null }),
          chat('blocked', { role: null }),
          chat('old', { role: null }),
          chat('worker', { role: 'worker' }),
          chat('shown', { role: null, onScreen: true }),
          chat('busy', { role: null, state: 'working', midTurn: true })
        ]
      })
    ).toEqual(['mine:owner'])
  })

  it('never closes a chat in sight — a pane or the right sidebar, window focused or not (05.12)', () => {
    const said = { text: 'Готово.\nЧат можно закрывать', at: T0 - 3 * HOUR }
    expect(
      ids({
        ...base,
        launch: (id) => (id === 'side-worker' ? launched()() : null),
        hasReport: () => true,
        lastSaid: () => said,
        sessions: [
          chat('mine', { role: null }),
          chat('side', { role: null, shown: true }),
          chat('side-worker', { shown: true }),
          chat('days', { role: null, shown: true, lastActivityAt: T0 - 72 * HOUR })
        ]
      })
    ).toEqual(['mine:owner'])
  })

  it('hears a question or a choice in the last lines, not in older ones (07.12)', () => {
    expect(hqKeepsOpen('Готово.\nДальше: a / b?\nЧат можно закрывать')).toBe(true)
    expect(hqKeepsOpen('Готово.\nВыкатить сейчас?')).toBe(true)
    expect(hqKeepsOpen('Готово.\nВыкатить сейчас?**')).toBe(true)
    expect(hqKeepsOpen('Выкатить сейчас? Могу сегодня.\nЧат можно закрывать')).toBe(true)
    expect(hqKeepsOpen('Вариант а / б, беру а.')).toBe(true)
    expect(hqKeepsOpen('Почему падало?\n1\n2\n3\n4\n5\n6\n7\n8\nЧат можно закрывать')).toBe(false)
    expect(hqKeepsOpen('A/B-тест и https://x.example/?q=1 готовы.\nЧат можно закрывать')).toBe(
      false
    )
    expect(hqKeepsOpen('DONE T3 · 2/3 строк, ок.')).toBe(false)
    expect(hqKeepsOpen('Готово:\n```\nreturn a / b\nok?\n```\nЧат можно закрывать')).toBe(false)
    expect(hqKeepsOpen('````md\n```\n````\nВыкатить?\nЧат можно закрывать')).toBe(true)
    // Codex 07.12 r2: ``` opening a line can be an inline span; the question after it stays
    expect(hqKeepsOpen('```npm run ship``` Ship now?\nЧат можно закрывать')).toBe(true)
    expect(hqKeepsOpen('Готово.\n```ts\nconst ok = a / b\n```\nЧат можно закрывать')).toBe(false)
  })

  it('reads the closing line with markdown around it, «Не закрывай» anywhere keeps the chat (T1)', () => {
    expect(hqSaysCanClose('**Чат можно закрывать.**')).toBe(true)
    expect(hqSaysCanClose('Чат можно закрывать, но сначала …')).toBe(false)
    expect(hqSaysCanClose(`${'x'.repeat(5000)}\nЧат можно закрывать`)).toBe(true)
    expect(hqSaysCanClose('Пожалуйста, не закрывай: жду Ann\nЧат можно закрывать')).toBe(false)
    expect(hqSaysCanClose('Готово. Не закрывай: жду Ann\nЧат можно закрывать')).toBe(false)
  })

  it('honors a fresh explicit finish from a worker with a retained task lock, even without a launch link', () => {
    const sessions = [
      chat('worker'),
      chat('lead', { role: 'lead' }),
      chat('waiting'),
      chat('stale'),
      chat('unreported')
    ]
    expect(
      ids({
        ...base,
        sessions,
        launch: () => null,
        onRow: new Set(sessions.map((s) => s.sessionId)),
        hasReport: (id) => id !== 'unreported',
        reportStatus: (id) => (id === 'waiting' ? 'waiting' : null),
        lastSaid: (id) => ({
          text: 'Готово.\nЧат можно закрывать',
          at: T0 - (id === 'stale' ? 5 : 3) * HOUR
        })
      })
    ).toEqual(['worker:owner'])
  })

  it('closes a launch never used after 30 min, not a young one or one that worked', () => {
    const sessions = [chat('empty', { lastActivityAt: 0 })]
    expect(ids({ ...base, hasReport: () => false, sessions })).toEqual(['empty:empty'])
    // Codex 07.12 r2: its reply read and empty closes it; a reply not read keeps it — a quick question
    // in its first minutes leaves no activity the sweep sees
    expect(ids({ ...base, hasReport: () => false, sessions, lastSaid: () => null })).toEqual([
      'empty:empty'
    ])
    expect(ids({ ...base, hasReport: () => false, sessions, lastSaid: () => undefined })).toEqual(
      []
    )
    expect(
      ids({ ...base, hasReport: () => false, launch: launched(T0 - 10 * MIN), sessions })
    ).toEqual([])
    expect(
      ids({
        ...base,
        hasReport: () => false,
        sessions: [chat('worked', { lastActivityAt: T0 - 3 * HOUR + 30 * MIN })]
      })
    ).toEqual([])
  })

  // B1 29.11 (owner «a»): a DONE row no longer holds its chat; it closes as soon as its turn ends.
  it('closes a chat whose plan rows are all DONE with a report, as soon as its turn ends', () => {
    const sessions = [
      chat('done-row', { lastActivityAt: T0 - 11 * MIN }),
      chat('done-mid', { lastActivityAt: T0 - 5 * MIN, midTurn: true }),
      chat('open-row', { lastActivityAt: T0 - 11 * MIN })
    ]
    const onRow = new Set(['done-row', 'done-mid', 'open-row'])
    const doneRow = new Set(['done-row', 'done-mid'])
    expect(ids({ ...base, onRow, doneRow, sessions })).toEqual(['done-row:done'])
    // C5: a DONE row closes its chat whether or not the turn left a report
    expect(ids({ ...base, onRow, doneRow, hasReport: () => false, sessions })).toEqual([
      'done-row:done'
    ])
    expect(ids({ ...base, onRow, doneRow, launch: () => null, sessions })).toEqual([])
    expect(ids({ ...base, onRow, sessions })).toEqual([])
  })

  // C5 (Codex 01.12): «noReport» marks only the DONE-row chat that never sent DONE to its Lead.
  it('marks a DONE-row chat noReport only when it sent no DONE to its Lead (C5)', () => {
    const sessions = [chat('silent'), chat('told'), chat('bare')]
    const onRow = new Set(['silent', 'told', 'bare'])
    const doneRow = new Set(['silent', 'told', 'bare'])
    const reportStatus = (id: string) => (id === 'told' ? ('done' as const) : null)
    const hasReport = (id: string) => id === 'silent'
    const flags = decideHqChatCleanup({
      ...base,
      onRow,
      doneRow,
      reportStatus,
      hasReport,
      sessions
    })
      .map((action) => `${action.sessionId}:${action.reason}:${action.noReport === true}`)
      .sort()
    expect(flags).toEqual(['bare:done:true', 'silent:done:true', 'told:done:false'])
  })

  // C4 30.11, case 1: the turn ended with «DONE ·» to the Lead; the row still says «in work».
  it('closes a chat whose last report is DONE even when its row is not DONE yet (C4)', () => {
    const sessions = [chat('reported', { lastActivityAt: T0 - 2 * MIN }), chat('row')]
    const reportStatus = (id: string) => (id === 'reported' ? ('done' as const) : null)
    const onRow = new Set(['reported', 'row'])
    expect(ids({ ...base, onRow, reportStatus, sessions })).toEqual(['reported:done'])
    // a chat the owner opened himself, or mid-turn, stays
    expect(ids({ ...base, onRow, reportStatus, launch: () => null, sessions })).toEqual([])
    expect(
      ids({
        ...base,
        onRow,
        reportStatus,
        sessions: [chat('reported', { midTurn: true, state: 'working' })]
      })
    ).toEqual([])
  })

  // C4, case 2: the Lead marks the row DONE after the turn; the next sweep closes the quiet chat.
  it('closes a quiet chat once its row turns DONE later (C4)', () => {
    const sessions = [chat('late', { lastActivityAt: T0 - 40 * MIN })]
    const onRow = new Set(['late'])
    expect(ids({ ...base, onRow, sessions })).toEqual([])
    expect(ids({ ...base, onRow, doneRow: new Set(['late']), sessions })).toEqual(['late:done'])
  })

  it('keeps a NEEDS DECISION / BLOCKED chat and a chat without a Lead open (C4)', () => {
    const sessions = [chat('asks'), chat('mine')]
    const reportStatus = (id: string) => (id === 'asks' ? ('waiting' as const) : ('done' as const))
    const launch = (id: string) => (id === 'mine' ? null : { by: 'claude_lead', at: T0 - 4 * HOUR })
    const doneRow = new Set(['asks', 'mine'])
    expect(ids({ ...base, doneRow, reportStatus, launch, sessions })).toEqual([])
    // quiet 2 h used to close a chat waiting on the owner; it does not now
    expect(ids({ ...base, reportStatus, launch, sessions: [chat('asks')] })).toEqual([])
  })

  // C4, case 3: chat 2 was launched by chat 1 and holds the row; chat 1 closes at once, no report asked.
  it('closes the earlier chat of a chain once the next one holds the row (C4)', () => {
    const sessions = [
      chat('chat1', { lastActivityAt: T0 - 3 * MIN }),
      chat('chat2', {
        address: 'acme-api/chat1',
        lastActivityAt: T0 - 1 * MIN,
        state: 'working',
        midTurn: true
      }),
      chat('sub', { role: 'sublead', lastActivityAt: T0 - 5 * MIN }),
      chat('boss', { role: 'lead' })
    ]
    const launch = (id: string) =>
      id === 'chat2'
        ? { by: 'chat1', at: T0 - 5 * MIN }
        : id === 'worker-of-sub'
          ? { by: 'sub', at: T0 - 5 * MIN }
          : id === 'chat1' || id === 'sub'
            ? { by: 'boss', at: T0 - 4 * HOUR }
            : null
    const onRow = new Set(['chat2', 'worker-of-sub', 'boss'])
    expect(ids({ ...base, onRow, launch, hasReport: () => false, sessions })).toEqual([
      'chat1:parked'
    ])
    // chat 1 whose last report waits for the owner stays too
    expect(
      ids({
        ...base,
        onRow,
        launch,
        hasReport: () => false,
        reportStatus: (id) => (id === 'chat1' ? 'waiting' : null),
        sessions
      })
    ).toEqual([])
    // chat 1 itself holding a row of its own stays
    expect(
      ids({
        ...base,
        onRow: new Set([...onRow, 'chat1']),
        launch,
        hasReport: () => false,
        sessions
      })
    ).toEqual([])
  })

  // hq-smart-close 07.12, live case 1: a Lead without a role launched two workers onto their own rows and
  // was closed as «its plan row went on to <worker>» while it waited for their DONE.
  it('keeps a Lead without a role that launched live workers, named in a plan, or waiting (07.12)', () => {
    const sessions = [
      chat('lead', { role: null, address: 'chat/lead-acme-9', lastActivityAt: T0 - 3 * HOUR }),
      chat('w1', { address: 'acme-api/w1', state: 'working', midTurn: true }),
      chat('w2', { address: 'acme-api/w2', state: 'working', midTurn: true })
    ]
    const launch = (id: string) =>
      id === 'lead'
        ? { by: 'boss', at: T0 - 5 * HOUR }
        : id === 'w1' || id === 'w2'
          ? { by: 'lead', at: T0 - 4 * HOUR }
          : null
    const onRow = new Set(['w1', 'w2'])
    const said = { text: 'Не закрывай: жду DONE от T1, T2', at: T0 - 3 * HOUR }
    expect(ids({ ...base, onRow, launch, sessions, lastSaid: () => said })).toEqual([])
    // its workers' rows are no handover, its words alone keep it once they are closed
    const closedWorkers = sessions.map((s) =>
      s.sessionId === 'lead' ? s : { ...s, tabOpen: false, state: 'closed' as const }
    )
    expect(
      ids({ ...base, onRow: new Set(), launch, sessions: closedWorkers, lastSaid: () => said })
    ).toEqual([])
    // the plan's `Lead chat:` line keeps it even with quiet words and no live workers
    const planLeads = [
      { file: 'p.md', current: ['`chat/lead-acme-9`', 'chat/lead-acme-9'], was: [], text: '' }
    ]
    const quietWords = { text: 'Сделано.', at: T0 - 3 * HOUR }
    expect(
      ids({
        ...base,
        onRow: new Set(),
        launch,
        sessions: closedWorkers,
        planLeads,
        lastSaid: () => quietWords
      })
    ).toEqual([])
    // a Lead it launched keeps it, unless the plan says it handed that Lead its plan («was: <it>»)
    const withLead = [
      ...closedWorkers,
      chat('newlead', {
        role: 'lead',
        address: 'chat/lead-acme-10',
        state: 'working',
        midTurn: true
      })
    ]
    const launchLead = (id: string) =>
      id === 'newlead' ? { by: 'lead', at: T0 - HOUR } : launch(id)
    const common = { ...base, onRow: new Set<string>(), launch: launchLead, sessions: withLead }
    expect(ids({ ...common, lastSaid: () => quietWords })).toEqual([])
    const passed = [
      { file: 'p.md', current: ['chat/lead-acme-10'], was: ['chat/lead-acme-9'], text: '' }
    ]
    expect(ids({ ...common, planLeads: passed, lastSaid: () => quietWords })).toEqual([
      'lead:quiet'
    ])
    // Codex 07.12 r2: a Lead line that names only the earlier session of a chain names its successor too
    const byOldId = [{ file: 'p.md', current: ['claude_oldlead'], was: [], text: '' }]
    const liveSessionOf = (id: string) => (id === 'claude_oldlead' ? 'lead' : id)
    const quietLead = {
      ...base,
      onRow: new Set<string>(),
      launch,
      sessions: closedWorkers,
      planLeads: byOldId,
      lastSaid: () => quietWords
    }
    expect(ids(quietLead)).toEqual(['lead:quiet'])
    expect(ids({ ...quietLead, liveSessionOf })).toEqual([])
    // and a plan handed to the new Lead's earlier session frees the chat that handed it
    const passedOld = [
      { file: 'p.md', current: ['claude_newlead0'], was: ['chat/lead-acme-9'], text: '' }
    ]
    expect(
      ids({
        ...common,
        planLeads: passedOld,
        liveSessionOf: (id) => (id === 'claude_newlead0' ? 'newlead' : id),
        lastSaid: () => quietWords
      })
    ).toEqual(['lead:quiet'])
    // the plans unread: nothing closes
    expect(ids({ ...base, planLeads: null, sessions: [chat('quiet')] })).toEqual([])
    // with none of that it closes as before
    expect(
      ids({
        ...base,
        onRow: new Set(),
        launch,
        sessions: closedWorkers,
        lastSaid: () => quietWords
      })
    ).toEqual(['lead:quiet'])
  })

  // hq-smart-close 07.12, live case 2: an owner's chat (no Lead, only a `send` link) asked the owner a / b / c,
  // and a hook appended «Чат можно закрывать»; it closed three minutes later.
  it('keeps any chat whose last words ask the owner, unless it handed off to a live chat (07.12)', () => {
    const asks = {
      text: 'Страница готова.\nКак дальше: a) публикую / b) правлю / c) жду?\nВыбери: a / b / c\nЧат можно закрывать',
      at: T0 - 3 * HOUR
    }
    expect(
      ids({
        ...base,
        launch: () => null,
        sessions: [chat('mine', { role: null })],
        lastSaid: () => asks
      })
    ).toEqual([])
    // a launched worker with a DONE line and a question stays; without the question it closes
    expect(ids({ ...base, sessions: [chat('w')], lastSaid: () => asks })).toEqual([])
    expect(
      ids({
        ...base,
        sessions: [chat('w')],
        lastSaid: () => ({ text: 'DONE T3 · влито, проверено.', at: T0 - 3 * HOUR })
      })
    ).toEqual(['w:quiet'])
    // a reply not read yet closes nothing but a handoff
    expect(ids({ ...base, sessions: [chat('w')], lastSaid: () => undefined })).toEqual([])
    // a handoff to a live successor closes whatever its words; to a closed one, the words hold it
    const keep = { text: 'Не закрывай: жду Ann', at: T0 - 3 * HOUR }
    const handed = [
      chat('old', { handedOffTo: 'new' }),
      chat('new', { state: 'working', midTurn: true })
    ]
    expect(ids({ ...base, sessions: handed, lastSaid: () => keep })).toEqual(['old:parked'])
    const gone = [
      chat('old', { handedOffTo: 'new' }),
      chat('new', { tabOpen: false, state: 'closed' })
    ]
    expect(ids({ ...base, sessions: gone, lastSaid: () => keep })).toEqual([])
  })

  it('an owner chat closes on «Чат можно закрывать» with no question (07.12); a pinned one never', () => {
    const sessions = [chat('mine', { role: null }), chat('kept', { role: null, pinned: true })]
    const done = { text: 'Выкачено, проверено.\nЧат можно закрывать', at: T0 - 3 * HOUR }
    expect(ids({ ...base, launch: () => null, sessions, lastSaid: () => done })).toEqual([
      'mine:owner'
    ])
    // hq-chat-pin (owner 19.12): a DONE report or DONE plan row does not close a pinned chat either
    const two = [chat('worker'), chat('pinned', { pinned: true })]
    const doneRow = new Set(['worker', 'pinned'])
    expect(ids({ ...base, doneRow, reportStatus: () => 'done', sessions: two })).toEqual([
      'worker:done'
    ])
  })

  it('closes nothing when the plan rows are not known, and at most five a sweep', () => {
    const many = Array.from({ length: 8 }, (_, i) => chat(`c${i}`))
    expect(ids({ ...base, onRow: null, sessions: many })).toEqual([])
    expect(ids({ ...base, sessions: many })).toHaveLength(5)
  })
})

// T15 23.12: a Lead closes on its own word, by the rules of any chat, once no plan of its own has an open row.
describe('a Lead closes itself (T15)', () => {
  const said = 'План закончен.\nЧат можно закрывать'
  const plan = (status: string, pad = '') =>
    hqPlanLeadRefsOf(
      new Map([
        [
          'p.md',
          `Lead chat: \`chat/lead-acme\` (boss)\n${pad}\n| # | Task | Chat | Status |\n|---|---|---|---|\n| T1 | a | x | DONE |\n| T2 (AC-1) | b | y | ${status} |\n`
        ]
      ])
    )
  const why = (over: Partial<Parameters<typeof decideHqChatCleanup>[0]>, text = said) => {
    const held: (string | null)[] = []
    const closes = decideHqChatCleanup({
      sessions: [chat('boss', { role: 'lead', address: 'chat/lead-acme' })],
      onRow: new Set(),
      launch: () => null,
      hasReport: () => true,
      lastSaid: () => ({ text, at: T0 - 3 * HOUR }),
      planLeads: plan('CANCELLED'),
      reportsHeld: () => false,
      held: (_id, _label, reason) => held.push(reason),
      now: T0,
      ...over
    })
    return closes.length > 0 ? closes.map((action) => action.reason).join() : held.join()
  }

  it('a lead whose plan is finished closes on its own word', () => {
    expect(why({})).toBe('owner')
    expect(why({ planLeads: [] })).toBe('owner')
    expect(why({ launch: () => ({ by: 'claude_old', at: T0 - 5 * HOUR }) })).toBe('owner')
    // Never on a finished plan, a DONE report or two quiet hours alone.
    const launched = {
      launch: () => ({ by: 'claude_old', at: T0 - 5 * HOUR }),
      reportStatus: () => 'done' as const,
      doneRow: new Set(['boss'])
    }
    expect(why(launched, 'DONE · всё влито.')).not.toBe('done')
    const noRole = [chat('boss', { role: null, address: 'chat/lead-acme' })]
    expect(why({ ...launched, sessions: noRole }, 'DONE · всё влито.')).toMatch(/^leadsPlan/)
    expect(why({}, 'Не закрывай: жду Ann')).toBe('')
    for (const over of [{ pinned: true }, { onScreen: true }]) {
      expect(
        why({ sessions: [chat('boss', { role: 'lead', address: 'chat/lead-acme', ...over })] })
      ).not.toBe('owner')
    }
  })

  it('a lead with an open plan row stays open whatever it says', () => {
    expect(why({ planLeads: plan('идёт') })).toBe('plan has open rows: p.md')
    // The rows sit past the part of a long plan its Lead line is read from.
    expect(why({ planLeads: plan('идёт', 'x'.repeat(9000)) })).toBe('plan has open rows: p.md')
    // A blank line inside the table, and another table after it, do not hide the open row.
    const split = (tail: string) =>
      hqPlanLeadRefsOf(
        new Map([
          [
            'p.md',
            `Lead chat: \`chat/lead-acme\` (boss)\n\n| # | Status |\n|---|---|\n| T1 | DONE |\n\n${tail}`
          ]
        ])
      )
    expect(why({ planLeads: split('| T2 | идёт |') })).toBe('plan has open rows: p.md')
    expect(why({ planLeads: split('| Chat | Room |\n|---|---|\n| a | b |') })).toBe('owner')
    expect(why({ planLeads: null })).toBe('')
    const next = chat('next', { role: 'lead', address: 'chat/lead-acme-2' })
    const handed = chat('boss', { role: 'lead', address: 'chat/lead-acme', handedOffTo: 'next' })
    expect(
      why({ sessions: [handed, next], only: new Set(['boss']), planLeads: plan('идёт') })
    ).toBe('plan has open rows: p.md')
  })

  it('a lead with a held batch of reports stays open', () => {
    expect(why({ reportsHeld: () => true })).toMatch(/^batch: reports/)
    expect(why({ reportsHeld: () => null })).toMatch(/^batch: .*not read/)
    expect(why({ reportsHeld: undefined })).toMatch(/^batch: .*not read/)
  })
})

describe('decideHqColdChat (L3)', () => {
  const cold = (over: Partial<HqLiveSession> = {}, tokens: number | null = 120_000) =>
    decideHqColdChat({ session: chat('w', over), tokens, from: 'claude_lead', now: T0 }).cold

  it('is cold only when quiet over an hour with 100k+ tokens', () => {
    expect(cold()).toBe(true)
    expect(cold({ lastActivityAt: T0 - 30 * MIN })).toBe(false)
    expect(cold({}, 50_000)).toBe(false)
    expect(cold({}, null)).toBe(false)
  })

  it('never for a Lead, a chat mid-turn, one the owner is in, or one writing to itself', () => {
    expect(cold({ role: 'lead' })).toBe(false)
    expect(cold({ midTurn: true, state: 'waiting' })).toBe(false)
    expect(cold({ onScreen: true })).toBe(false)
    expect(decideHqColdChat({ session: chat('w'), tokens: 200_000, from: 'w', now: T0 }).cold).toBe(
      false
    )
  })
})

describe('the sweep and the send (A5, L3)', () => {
  let db: PulseDb
  let live: HqLiveSession[]
  let cleanup: HqDispatcherCleanupMode
  let coldOn: boolean
  let closed: string[]
  let logged: string[]
  let reply: { text: string; at: number } | null
  let lastReplies: { text: string; at: number }[] | null
  let launched: string[]
  let delivered: { sessionId: string; prompt: string }[]
  let service: HqSessionsService
  let launchOf: (sessionId: string) => { by: string; at: number } | null
  let reportLeadOf: (sessionId: string) => string | null
  let planGate: Promise<void>
  let plans: HqPlanLeadRef[]
  let reportsHeld: boolean | null
  let onReply: (() => void) | null

  beforeEach(() => {
    db = new PulseDb(':memory:')
    live = []
    cleanup = 'on'
    coldOn = false
    closed = []
    logged = []
    reply = null
    lastReplies = null
    launched = []
    delivered = []
    reportLeadOf = () => null
    launchOf = (sessionId) =>
      sessionId === 'mine' ? null : { by: 'claude_lead', at: T0 - 5 * HOUR }
    planGate = Promise.resolve()
    plans = []
    reportsHeld = false
    onReply = null
    service = createHqSessions({
      mode: () => 'off',
      enabled: () => true,
      autoHandoff: () => false,
      roomOf: async () => 'acme',
      dispatcherCaller: () => ({ cwd: '/hq' }),
      pulse: {
        list: (query) => db.listJournal(query),
        record: (inputs) => db.recordJournal(inputs),
        noteSessions: (inputs) => db.noteSessions(inputs),
        getSession: (sessionId) => db.getSession(sessionId),
        releaseAddress: (sessionId, address, at) => db.releaseSessionAddress(sessionId, address, at)
      },
      live: async () => live,
      send: async () => {
        throw new Error('not used')
      },
      workspaceFor: async (_project, worktreeId) => ({
        worktreeId: worktreeId ?? 'r-api::/w/api',
        name: 'Acme API'
      }),
      launch: async (worktreeId) => {
        launched.push(worktreeId)
        return { ok: true, sessionId: `claude_new${launched.length}`, worktreeId }
      },
      limit: async () => true,
      nameChat: async () => {},
      deliver: async (sessionId, prompt) => {
        delivered.push({ sessionId, prompt })
        return true
      },
      offers: () => [],
      startHandoff: async () => ({ ok: true }),
      planLeads: async () => {
        await planGate
        return plans
      },
      reportsHeld: () => reportsHeld,
      launchedBy: () => null,
      reassignLead: async () => ({ ok: true, moved: 0 }),
      closeChat: async (sessionId) => {
        closed.push(sessionId)
        return true
      },
      cleanupMode: () => cleanup,
      planRowChats: () => new Set(['row', 'finished']),
      doneRowChats: async () => new Set(['finished']),
      launchOf: (sessionId) => launchOf(sessionId),
      reportLeadOf: (sessionId) => reportLeadOf(sessionId),
      threadExists: (address) => address === 'acme-api/w-export',
      coldChatHandoff: () => coldOn,
      contextTokens: async () => 150_000,
      sync: async () => {},
      now: () => T0,
      lastReply: async () => {
        onReply?.()
        return lastReplies ? (lastReplies.shift() ?? null) : reply
      },
      log: (line) => logged.push(line)
    })
  })

  afterEach(() => db.close())

  it('closes only done chats off every plan row, with the dispatcher itself off', async () => {
    db.recordJournal(['done1', 'row', 'mine', 'lead'].map((id) => report(id, T0 - 3 * HOUR)))
    live = [
      chat('done1'),
      chat('row'),
      chat('mine'),
      chat('lead', { role: 'lead' }),
      chat('busy', { state: 'working', midTurn: true })
    ]
    const result = await service.sweep({ run: true })
    expect(result.actions.filter((action) => action.kind === 'cleanup')).toHaveLength(1)
    expect(closed).toEqual(['done1'])
    expect(db.listJournal({ kind: HQ_JOURNAL_KIND.sessionClose })).toHaveLength(1)
  })

  it('stale reports cannot fill the sweep and block a later finished chat', async () => {
    live = [
      ...Array.from({ length: 5 }, (_, i) => chat(`old${i}`)),
      chat('later', { lastActivityAt: T0 - 2 * HOUR })
    ]
    db.recordJournal(
      live.map((s) => report(s.sessionId, s.sessionId === 'later' ? T0 - 2 * HOUR : T0 - 6 * HOUR))
    )
    await service.sweep({ run: true })
    expect(closed).toEqual(['later'])
  })

  it('writes the real reason of its close, and keeps a chat whose newest reply asks the owner (07.12)', async () => {
    db.recordJournal([report('done1', T0 - 3 * HOUR), report('asks', T0 - 3 * HOUR)])
    live = [chat('done1')]
    reply = { text: 'DONE · готово.', at: T0 - 3 * HOUR }
    await service.sweep({ run: true })
    expect(closed).toEqual(['done1'])
    const titles = db.listJournal({ kind: HQ_JOURNAL_KIND.sessionClose }).map((row) => row.title)
    expect(titles).toHaveLength(1)
    expect(titles[0]).toMatch(/^Closed to History/)
    expect(titles[0]).not.toMatch(/took .* over/)
    live = [chat('asks')]
    lastReplies = [
      { text: 'DONE · готово.', at: T0 - 3 * HOUR },
      { text: 'Выкатить сейчас: a / b?', at: T0 - 3 * HOUR }
    ]
    await service.sweep({ run: true })
    expect(closed).toEqual(['done1'])
    expect(logged.some((line) => line.includes('asks: its last reply asks'))).toBe(true)
  })

  it('rechecks the explicit finish of a worker with a retained row before closing', async () => {
    db.recordJournal([report('row', T0 - 3 * HOUR)])
    live = [chat('row')]
    reply = { text: 'Закончил.\nЧат можно закрывать', at: T0 - 3 * HOUR }
    lastReplies = [reply, { text: 'Не закрывай: жду CI', at: T0 - 3 * HOUR }]
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    lastReplies = null
    await service.sweep({ run: true })
    expect(closed).toEqual(['row'])
  })

  // T15: everything the decision asked of a Lead is asked again on the fresh state right before the close.
  it('rechecks a Lead before the close: plan rows, held reports, screen, pin', async () => {
    const boss = (over: Partial<HqLiveSession> = {}) => [chat('boss', { role: 'lead', ...over })]
    const open = [{ file: 'p.md', current: ['boss'], was: [], text: '', openRows: true }]
    const changes: [string, () => void][] = [
      ['plan has open rows', () => (plans = open)],
      ['batch: reports', () => (reportsHeld = true)],
      ['batch: ', () => (reportsHeld = null)],
      ['inSight', () => (live = boss({ onScreen: true }))],
      ['pinned', () => (live = boss({ pinned: true }))],
      ['answerUnread', () => (live = boss({ answerUnread: true }))]
    ]
    for (const [why, change] of changes) {
      live = boss()
      plans = []
      reportsHeld = false
      logged = []
      reply = { text: 'Готово.\nЧат можно закрывать', at: T0 - 3 * HOUR }
      let reads = 0
      launchOf = () => null
      onReply = () => {
        reads += 1
        // The first read of a turn is remembered; each round is a turn of its own.
        if (reads === 2) {
          change()
        }
      }
      live = [
        { ...live[0], lastActivityAt: T0 - 3 * HOUR - changes.findIndex((c) => c[0] === why) }
      ]
      await service.sweep({ run: true })
      expect(reads, why).toBe(2)
      expect(closed, why).toEqual([])
      expect(logged.join(), why).toContain(`stays open: ${why}`)
    }
    onReply = null
    plans = []
    reportsHeld = false
    live = boss()
    await service.sweep({ run: true })
    expect(closed).toEqual(['boss'])
  })

  // T15: the check before the close refused every Lead by its role, so the 2-day rule never reached one.
  it('a Lead quiet 2 days closes in the sweep, unless its plan has an open row by then', async () => {
    const old = T0 - 3 * 24 * HOUR
    launchOf = () => null
    live = [chat('boss', { role: 'lead', lastActivityAt: old })]
    reply = { text: 'Сделано.', at: old }
    let reads = 0
    onReply = () => {
      reads += 1
      if (reads === 2) {
        plans = [{ file: 'p.md', current: ['boss'], was: [], text: '', openRows: true }]
      }
    }
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(logged.join()).toContain('stays open: plan has open rows')
    onReply = null
    plans = [{ file: 'p.md', current: ['boss'], was: [], text: '', openRows: false }]
    await service.sweep({ run: true })
    expect(closed).toEqual(['boss'])
  })

  it('owner chat closes in the sweep, reading the whole last reply, and logs hq-owner-autoclose (T1)', async () => {
    live = [chat('mine', { role: null })]
    reply = { text: `${'x'.repeat(5000)}\nСделано.\nЧат можно закрывать`, at: T0 - 3 * HOUR }
    await service.sweep({ run: true })
    expect(closed).toEqual(['mine'])
    expect(logged.some((line) => line.startsWith('hq-owner-autoclose: closed'))).toBe(true)
  })

  it('owner chat stays open when a newer turn ended its reply less than 10 s ago (T1)', async () => {
    live = [chat('mine', { role: null })]
    lastReplies = [
      { text: 'Готово.\nЧат можно закрывать', at: T0 - 3 * HOUR },
      { text: 'Ещё готово.\nЧат можно закрывать', at: T0 - 3_000 }
    ]
    await service.sweep({ run: true })
    expect(closed).toEqual([])
  })

  it('owner chat stays open when its newest reply says «Не закрывай» by the time of the close (T1)', async () => {
    live = [chat('mine', { role: null })]
    const replies = [
      { text: 'Готово.\nЧат можно закрывать', at: T0 - 3 * HOUR },
      { text: 'Не закрывай: жду Ann', at: T0 - 1_000 }
    ]
    lastReplies = replies
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(logged.some((line) => line.includes('no longer says it can close'))).toBe(true)
  })

  // Codex 07.12 r2: the close asks again who the chat coordinates, on the fresh snapshot.
  it('keeps a chat whose launched chat opened after the sweep queued it', async () => {
    db.recordJournal([report('boss', T0 - 3 * HOUR)])
    live = [chat('boss', { role: null, address: 'chat/boss' })]
    reply = { text: 'DONE · готово.', at: T0 - 3 * HOUR }
    let reads = 0
    onReply = () => {
      reads += 1
      if (reads === 2) {
        live = [...live, chat('kid', { address: 'acme-api/kid', state: 'working', midTurn: true })]
        launchOf = (id) => ({ by: id === 'kid' ? 'boss' : 'claude_lead', at: T0 - 5 * HOUR })
      }
    }
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(logged.some((line) => line.includes('coordinates: it launched acme-api/kid'))).toBe(true)
  })

  // T39: a replaced Lead stayed open for chats that report to the new one, which could close under them.
  it('an open chat holds its current Lead, not the replaced one that launched it', async () => {
    db.recordJournal([report('old', T0 - 3 * HOUR), report('new', T0 - 3 * HOUR)])
    live = [
      chat('old', { role: null, address: 'chat/old' }),
      chat('new', { role: null, address: 'chat/new' }),
      chat('kid', { address: 'acme-api/kid', state: 'working', midTurn: true })
    ]
    reply = { text: 'DONE · готово.', at: T0 - 3 * HOUR }
    launchOf = (id) => ({ by: id === 'kid' ? 'old' : 'claude_lead', at: T0 - 5 * HOUR })
    reportLeadOf = (id) => (id === 'kid' ? 'new' : null)
    await service.sweep({ run: true })
    expect(closed).toEqual(['old'])
  })

  // The first chat of a long chain leaves the list after a week; its thread stays in the journal.
  it('closes the second chat of a chain whose first one is no longer listed', async () => {
    db.recordJournal([report('boss', T0 - 3 * HOUR)])
    const kid = chat('kid', { address: 'acme-api/w-export-3', state: 'working', midTurn: true })
    live = [chat('boss', { address: 'acme-api/w-export-2' }), kid]
    launchOf = (id) => ({ by: id === 'kid' ? 'boss' : 'claude_lead', at: T0 - 5 * HOUR })
    await service.sweep({ run: true })
    expect(closed).toEqual(['boss'])
  })

  // Codex 07.12 r2: a launch that looks unused closes only on a reply read empty, never on a failed read.
  it('keeps a seemingly unused launch whose reply cannot be read at the close', async () => {
    live = [chat('empty', { lastActivityAt: 0 })]
    reply = null
    let reads = 0
    onReply = () => {
      reads += 1
      if (reads === 2) {
        throw new Error('the chat journal cannot be read')
      }
    }
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(logged.some((line) => line.includes('could not be read'))).toBe(true)
  })

  // Codex 07.12 r2: `orca hq sessions --cleanup on --run` during a timer sweep that read «report».
  it('a run under a newly saved cleanup mode waits out the sweep in flight, then runs under it', async () => {
    db.recordJournal([report('done1', T0 - 3 * HOUR)])
    live = [chat('done1')]
    cleanup = 'report'
    let open = (): void => {}
    planGate = new Promise((resolve) => {
      open = resolve
    })
    const first = service.sweep({ run: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    cleanup = 'on'
    const second = service.sweep({ run: true })
    open()
    await first
    await second
    expect(closed).toEqual(['done1'])
  })

  it("closes a DONE row's chat when its turn is over (B1)", async () => {
    db.recordJournal([report('finished', T0 - 12 * MIN), report('row', T0 - 3 * HOUR)])
    live = [chat('finished', { lastActivityAt: T0 - 12 * MIN }), chat('row')]
    await service.sweep({ run: true })
    expect(closed).toEqual(['finished'])
  })

  it('report mode writes «Would close» and closes nothing; off lists nothing', async () => {
    db.recordJournal([report('done1', T0 - 3 * HOUR)])
    live = [chat('done1')]
    cleanup = 'report'
    await service.sweep({ run: true })
    expect(closed).toEqual([])
    expect(db.listJournal({ kind: HQ_JOURNAL_KIND.sessionPlan })[0]?.title).toMatch(
      /^Would close acme-api\/done1 to History/
    )
    cleanup = 'off'
    expect((await service.sweep({ plan: true })).actions).toEqual([])
  })

  it('a message to a cold chat opens a new chat from its report; off, it goes as before', async () => {
    live = [chat('w')]
    expect(await service.coldHandoff({ sessionId: 'w', work: 'next step', from: null })).toBe(null)
    coldOn = true
    expect(await service.coldHandoff({ sessionId: 'w', work: 'next step', from: null })).toBe(
      'claude_new1'
    )
    expect(delivered[0]?.sessionId).toBe('claude_new1')
    expect(delivered[0]?.prompt).toContain('next step')
    expect(db.getSession('claude_new1')?.parentSessionId).toBe('w')
  })
})
