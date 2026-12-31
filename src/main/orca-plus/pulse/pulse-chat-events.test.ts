import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import {
  CHAT_EVENTS_BACKFILL,
  appendChatEvent,
  chatEventsAtPlace,
  chatEventsOf,
  ensureChatEvents,
  pruneChatEvents,
  resetChatEventsPruneClock
} from './pulse-chat-events'
import { firstOfHandoffs } from './pulse-chat-opened'
import { linkChat } from './pulse-chat-links'
import { moveChatLead } from './pulse-chat-lead-moves'
import { noteSessions, releaseSessionAddress } from './pulse-sessions'
import { recordJournal } from './pulse-journal'
import { recordAgentSend } from './pulse-sent'
import { bindChosenThread, logRoute } from './pulse-router-graph'
import {
  cancelAutoOutcome,
  logChoice,
  logOutcome,
  rewriteAutoOutcome
} from './pulse-router-outcomes'
import { recordRouterRefusal, recordRouterSend } from './pulse-router-sends'
import { recordRouterAnswerMark, routerAnswerMarksApi } from './pulse-router-answer-marks'
import { PULSE_SCHEMA_VERSION } from './pulse-schema'
import type { HqJournalInput, HqSessionInput } from '../../../shared/hq-journal'

const DAY = 24 * 60 * 60_000
const journalRow = (input: Pick<HqJournalInput, 'kind' | 'sessionId' | 'refId'> & { at: number }) =>
  ({
    workspace: 'w',
    project: null,
    address: null,
    personId: null,
    title: input.kind,
    needs: 'nobody',
    replyTo: null,
    refKind: input.refId ? 'session' : null,
    source: 'test',
    dedupeKey: `${input.kind}:${input.sessionId}:${input.at}`,
    ...input
  }) as HqJournalInput
const seen = (
  input: Partial<HqSessionInput> & Pick<HqSessionInput, 'sessionId' | 'state' | 'at'>
) =>
  ({
    address: null,
    agent: null,
    worktreeId: null,
    workspace: 'w',
    project: null,
    contextPct: null,
    parentSessionId: null,
    taskRef: null,
    ...input
  }) as HqSessionInput
const open: PulseCore[] = []
function core(): PulseCore {
  let n = 0
  const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => `id-${(n += 1)}` })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})
const kinds = (c: PulseCore): Record<string, number> =>
  Object.fromEntries(
    c.db
      .prepare('SELECT kind, COUNT(*) AS n FROM chat_events GROUP BY kind')
      .all()
      .map((row) => [String(row.kind), Number(row.n)])
  )
const count = (c: PulseCore): number =>
  Number(c.db.prepare('SELECT COUNT(*) AS n FROM chat_events').get()?.n)

describe('chat events: the table', () => {
  it('is a side table: the schema version stays, and rows are append-only', () => {
    const c = core()
    expect(Number(c.db.pragma('user_version', { simple: true }))).toBe(PULSE_SCHEMA_VERSION)
    appendChatEvent(c, { kind: 'close', at: 5, sessionId: 'Ann', dedupe: 'close:Ann' })
    appendChatEvent(c, { kind: 'close', at: 6, sessionId: 'Ann', dedupe: 'close:Ann' })
    expect(count(c)).toBe(1)
    expect(() => c.db.prepare("UPDATE chat_events SET kind = 'send'").run()).toThrow(/append-only/)
  })

  it('drops rows older than the kept days, 60 by default', () => {
    const c = core()
    const now = 100 * DAY
    appendChatEvent(c, { kind: 'close', at: now - 61 * DAY, sessionId: 'Ann', dedupe: 'a' })
    appendChatEvent(c, { kind: 'close', at: now - 59 * DAY, sessionId: 'Bob', dedupe: 'b' })
    appendChatEvent(c, { kind: 'close', at: now - 5 * DAY, sessionId: 'Acme', dedupe: 'c' })
    expect(pruneChatEvents(c, now, 10)).toBe(2)
    expect(count(c)).toBe(1)
    expect(pruneChatEvents(c, now + 70 * DAY, null)).toBe(1)
    expect(pruneChatEvents(c, now, 0)).toBe(0)
  })

  it('keeps who opened a chat however old: without it his card would go before his Done (P9)', () => {
    const c = core()
    appendChatEvent(c, { kind: 'opened', at: 1, sessionId: 'Ann', dedupe: 'opened:Ann' })
    expect(pruneChatEvents(c, 400 * DAY)).toBe(0)
    expect(kinds(c)).toEqual({ opened: 1 })
  })

  it('a write prunes old rows itself, at most every six hours', () => {
    let now = 100 * DAY
    const c = new PulseCore(':memory:', { now: () => now, newId: () => 'n' })
    open.push(c)
    resetChatEventsPruneClock()
    appendChatEvent(c, { kind: 'close', at: now - 61 * DAY, sessionId: 'Ann', dedupe: 'a' })
    appendChatEvent(c, { kind: 'close', at: now - 61 * DAY, sessionId: 'Bob', dedupe: 'b' })
    expect(count(c)).toBe(1)
    now += 60_000
    appendChatEvent(c, { kind: 'close', at: now - 61 * DAY, sessionId: 'Acme', dedupe: 'c' })
    expect(count(c)).toBe(2)
  })

  it('undoes by dropping the table, and a later open makes and fills it again', () => {
    const c = core()
    linkChat(c, { sessionId: 'W1', parentSessionId: 'L1', via: 'launch', at: 10 })
    c.db.exec('DROP TABLE chat_events')
    ensureChatEvents(c.db)
    expect(kinds(c)).toEqual({ launch: 1 })
  })
})

describe('chat events: live writers', () => {
  it('a send through Approve keeps the ts Slack returned and the sending chat', () => {
    const c = core()
    recordAgentSend(c, {
      key: 'slack:D0ACME:1700000000.000100',
      ts: '1700000000.000200',
      at: 50,
      text: 'Hi Bob',
      link: null,
      title: 'Bob',
      project: null,
      sessionId: 'S1',
      call: { sessionId: 'claude-1', toolUseId: 'tool-1' }
    })
    const [send] = chatEventsOf(c, 'S1')
    expect(send).toMatchObject({
      kind: 'send',
      channel: 'D0ACME',
      ts: '1700000000.000200',
      threadTs: '1700000000.000100',
      source: 'live'
    })
    expect(chatEventsAtPlace(c, 'D0ACME', '1700000000.000100')).toHaveLength(1)
  })

  it('launch, relay, handoff, close and a Lead move each leave one row', () => {
    const c = core()
    linkChat(c, { sessionId: 'W1', parentSessionId: 'L1', via: 'launch', at: 10 })
    linkChat(c, { sessionId: 'W2', parentSessionId: 'L1', via: 'send', at: 11 })
    // A parent link alone is not a handoff yet (it is reserved before the new chat takes the work).
    noteSessions(c, [seen({ sessionId: 'W1b', state: 'working', at: 20, parentSessionId: 'W1' })])
    noteSessions(c, [seen({ sessionId: 'W1b', state: 'closed', at: 30 })])
    recordJournal(c, [
      journalRow({ kind: 'session.handoff', sessionId: 'W1b', refId: 'W1', at: 21 }),
      journalRow({ kind: 'session.close', sessionId: 'W1b', refId: null, at: 35 })
    ])
    noteSessions(c, [seen({ sessionId: 'W3', state: 'working', at: 32, address: 'acme/w3' })])
    releaseSessionAddress(c, 'W3', 'acme/w3', 33)
    moveChatLead(c, {
      chat: 'acme/w2',
      sessionId: 'W2',
      fromLead: 'acme/lead-1',
      toLead: 'acme/lead-2',
      toSessionId: 'L2',
      at: 40,
      whole: true
    })
    expect(kinds(c)).toEqual({
      launch: 1,
      relay: 1,
      handoff: 1,
      close: 2,
      lead_move: 1,
      lead_handover: 1
    })
    expect(chatEventsOf(c, 'W1b').map((e) => [e.kind, e.at])).toEqual([
      ['handoff', 21],
      ['close', 35]
    ])
  })

  it('keeps the first message to a chat nobody launched, and the launch that comes after it (TR1)', () => {
    const c = core()
    linkChat(c, { sessionId: 'W1', parentSessionId: 'P1', via: 'send', at: 1 })
    linkChat(c, { sessionId: 'W1', parentSessionId: 'P2', via: 'send', at: 2 })
    linkChat(c, { sessionId: 'W1', parentSessionId: 'L1', via: 'launch', at: 3 })
    linkChat(c, { sessionId: 'W1', parentSessionId: 'P3', via: 'send', at: 4 })
    expect(chatEventsOf(c, 'W1').map((e) => [e.kind, e.otherSessionId])).toEqual([
      ['relay', 'P1'],
      ['launch', 'L1']
    ])
  })

  it('a chat goes back through its handoffs to the one that started the work; a launch is not one (T23)', () => {
    const c = core()
    const handoff = (sessionId: string, otherSessionId: string, at: number) =>
      appendChatEvent(c, {
        kind: 'handoff',
        at,
        sessionId,
        otherSessionId,
        dedupe: `h:${sessionId}`
      })
    handoff('two', 'one', 1)
    handoff('three', 'two', 2)
    handoff('one', 'three', 3)
    appendChatEvent(c, {
      kind: 'launch',
      at: 4,
      sessionId: 'worker',
      otherSessionId: 'one',
      dedupe: 'l'
    })
    expect(firstOfHandoffs(c, 'worker')).toBe('worker')
    expect(firstOfHandoffs(c, 'three')).toBe('one')
  })

  it('a plan-only Lead handover (same thread) leaves one lead_handover, live and from the backfill (Codex 08.12)', () => {
    const plan = (c: PulseCore, from: string, to: string, at: number, address?: string) =>
      recordJournal(c, [
        {
          ...journalRow({ kind: 'session.plan', sessionId: from, refId: to, at }),
          address: address ?? null,
          dedupeKey: `session.plan:lead-handover:${from}:${to}`
        }
      ])
    const live = core()
    plan(live, 'L1', 'L2', 50)
    expect(chatEventsOf(live, 'L2').map((e) => [e.kind, e.at, e.detail])).toEqual([
      ['lead_handover', 50, { fromSession: 'L1', planOnly: true }]
    ])
    // A reassign already logged this handover: the plan row adds none.
    const moved = core()
    moveChatLead(moved, {
      chat: 'acme/w2',
      sessionId: 'W2',
      fromLead: 'acme/lead-1',
      toLead: 'acme/lead-2',
      toSessionId: 'L4',
      at: 59,
      whole: true
    })
    plan(moved, 'L3', 'L4', 60, 'acme/lead-1')
    expect(kinds(moved).lead_handover).toBe(1)
    // B took over another Lead's team before: no record of this handover, so it is logged.
    plan(moved, 'L5', 'L4', 61)
    expect(kinds(moved).lead_handover).toBe(2)
    // Codex r2: the handover history, not the current table — B handed the team back, so the reassign's
    // row left lead_handovers, while its event stays; the plan row of that same move adds none.
    moved.db.exec("DELETE FROM lead_handovers WHERE to_session_id = 'L4'")
    plan(moved, 'L7', 'L4', 62, 'acme/lead-1')
    expect(kinds(moved).lead_handover).toBe(2)
    // A database whose log predates the step (no step mark): the next open fills it, once.
    const old = core()
    plan(old, 'L5', 'L6', 70)
    old.db.exec("DELETE FROM chat_events WHERE kind = 'lead_handover'")
    old.db.exec('DROP TABLE chat_events_steps')
    ensureChatEvents(old.db)
    ensureChatEvents(old.db)
    expect(chatEventsOf(old, 'L6').map((e) => e.kind)).toEqual(['lead_handover'])
    // Codex r2: once filled, a pruned plan handover does not come back on the next open
    old.db.exec("DELETE FROM chat_events WHERE kind = 'lead_handover'")
    ensureChatEvents(old.db)
    expect(chatEventsOf(old, 'L6')).toEqual([])
    // and the backfill of a fresh log finds it too
    old.db.exec('DELETE FROM chat_events')
    old.db.exec(CHAT_EVENTS_BACKFILL)
    expect(chatEventsOf(old, 'L6').map((e) => e.kind)).toEqual(['lead_handover'])
  })

  it('a plan handover with no event log still records its journal row (Codex r3)', () => {
    const c = core()
    c.db.exec('DROP TABLE chat_events')
    recordJournal(c, [
      {
        ...journalRow({ kind: 'session.plan', sessionId: 'L1', refId: 'L2', at: 50 }),
        dedupeKey: 'session.plan:lead-handover:L1:L2'
      }
    ])
    expect(
      c.db.prepare("SELECT COUNT(*) AS n FROM journal WHERE kind = 'session.plan'").get()?.n
    ).toBe(1)
  })

  it('a retried Wrong chat binds the thread once: no second bind_choice, the first time kept (Codex r2)', () => {
    const c = core()
    bindChosenThread(c, { channel: 'C0ACME', threadTs: '1.000001', chat: 'S2', at: 10 })
    bindChosenThread(c, { channel: 'C0ACME', threadTs: '1.000001', chat: 'S2', at: 20 })
    expect(kinds(c).bind_choice).toBe(1)
    expect(
      c.db.prepare("SELECT at FROM router_bindings WHERE ts = 'choice:1.000001'").get()?.at
    ).toBe(10)
    // another chat is a new choice
    bindChosenThread(c, { channel: 'C0ACME', threadTs: '1.000001', chat: 'S3', at: 30 })
    expect(kinds(c).bind_choice).toBe(2)
  })

  it('a 👾 once per message, the route, the router send and the owner fix', () => {
    const c = core()
    const key = 'slack:C0ACME:1700000000.000300'
    logRoute(c, {
      key: 'slack:C0ACME:1.000009',
      at: 59,
      how: 'ref',
      target: 'S1',
      top: [],
      auto: false
    })
    logRoute(c, {
      key,
      at: 60,
      how: 'crumb',
      target: 'S1',
      top: ['S1'],
      auto: false,
      mark: 'intake'
    })
    recordRouterAnswerMark(c, 'hq-intake:C0ACME:1700000000.000300', 'routed', 61)
    recordRouterSend(c, key, 'S1', 62)
    recordRouterRefusal(c, key, 'S1', 63, 'not-mine')
    recordRouterRefusal(c, key, 'S1', 65, 'not-mine')
    logChoice(c, key, 'S2', 64)
    logChoice(c, key, 'S3', 66)
    bindChosenThread(c, { channel: 'C0ACME', threadTs: '1700000000.000300', chat: 'S2', at: 64 })
    expect(kinds(c)).toEqual({
      mark: 1,
      answer_mark: 1,
      route: 2,
      router_send: 1,
      router_refusal: 1,
      owner_choice: 1,
      route_fix: 1,
      outcome: 1,
      bind_choice: 1
    })
    const choice = chatEventsOf(c, 'S2').find((e) => e.kind === 'owner_choice')
    expect(choice).toMatchObject({ otherSessionId: 'S1', detail: { fix: true } })
    // A lookup by the message finds its route, send and outcome too, not just the 👾.
    expect(chatEventsAtPlace(c, 'C0ACME', '1700000000.000300').map((e) => e.kind)).toEqual([
      'mark',
      'route',
      'answer_mark',
      'router_send',
      'router_refusal',
      'owner_choice',
      'route_fix',
      'outcome',
      'bind_choice'
    ])
  })

  it('Codex r2: an ignored route write, a 🆕 chat the router started, a paste, a reply in a thread', () => {
    const c = core()
    const key = 'slack:C0ACME:1700000000.000510'
    const route = { key, how: 'crumb', target: 'S1', top: ['S1'], auto: false }
    // A reply's 👾 seen in intake carries its thread root; the route by the reply's key finds it.
    logRoute(c, { ...route, at: 1, mark: 'intake', threadTs: '1700000000.000500' })
    expect(chatEventsAtPlace(c, 'C0ACME', '1700000000.000500').map((e) => e.kind)).toEqual([
      'mark',
      'route'
    ])
    // Same target, new send: a new route event; the same snapshot again adds nothing.
    logRoute(c, { ...route, at: 2, auto: true, replace: true })
    logRoute(c, { ...route, at: 3, auto: true, replace: true })
    // Closed card: router_log keeps its row, so no route event for the new target.
    c.db.prepare("UPDATE router_log SET outcome = 'skipped', outcome_at = 4 WHERE key = ?").run(key)
    logRoute(c, { ...route, at: 5, target: 'S9', top: ['S9'], replace: true })
    expect(kinds(c)).toMatchObject({ mark: 1, route: 2 })
    // 🆕: the router's own chat is no owner choice.
    const fresh = 'slack:C0ACME:1700000000.000520'
    logRoute(c, { key: fresh, at: 6, how: 'new-mark', target: 'new', top: ['new'], auto: true })
    logChoice(c, fresh, 'N1', 7, 'router')
    // A matched paste on a card the router did not send is the owner's pick.
    const pasted = 'slack:C0ACME:1700000000.000530'
    logRoute(c, { key: pasted, at: 8, how: 'crumb', target: 'S1', top: ['S1'], auto: false })
    logOutcome(c, pasted, { outcome: 'paste', at: 9, chosen: 'S2' })
    const choices = c.db
      .prepare("SELECT ref, session_id FROM chat_events WHERE kind = 'owner_choice'")
      .all()
    expect(choices).toEqual([{ ref: pasted, session_id: 'S2' }])
  })

  it('a 👾 the intake saw keeps the message: thread root, author, text', () => {
    const c = core()
    const api = routerAnswerMarksApi(() => c)
    api.markSeen('hq-intake:C0ACME:1700000000.000610', 5, 'intake', '1700000000.000600', {
      author: 'Ann',
      authorId: 'U0ANN',
      text: 'Where is my box?'
    })
    api.markSeen('hq-intake:C0ACME:1700000000.000610', 6, 'intake', null)
    const rows = chatEventsAtPlace(c, 'C0ACME', '1700000000.000600')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      ts: '1700000000.000610',
      detail: { author: 'Ann', authorId: 'U0ANN', text: 'Where is my box?' }
    })
  })

  it('a cancelled auto-send stays in the history of the chat it went to', () => {
    const c = core()
    const key = 'slack:C0ACME:1700000000.000400'
    logRoute(c, {
      key,
      at: 1,
      how: 'thread',
      target: 'S1',
      top: ['S1'],
      auto: true,
      mark: 'intake'
    })
    c.db.prepare("UPDATE router_log SET chosen = 'S1', chosen_at = 2 WHERE key = ?").run(key)
    cancelAutoOutcome(c, key, 3)
    expect(chatEventsOf(c, 'S1').map((e) => e.kind)).toEqual(['route', 'outcome'])
  })

  it('a retried Wrong chat or Cancel adds no second outcome or owner choice (Codex 08.12)', () => {
    const c = core()
    const key = 'slack:C0ACME:1700000000.000500'
    logRoute(c, {
      key,
      at: 1,
      how: 'thread',
      target: 'S1',
      top: ['S1'],
      auto: true,
      mark: 'intake'
    })
    c.db.prepare("UPDATE router_log SET chosen = 'S1', chosen_at = 2 WHERE key = ?").run(key)
    const fix = { chosen: 'S2', reason: 'wrong-chat', by: 'owner' as const }
    rewriteAutoOutcome(c, key, { ...fix, at: 3 })
    rewriteAutoOutcome(c, key, { ...fix, at: 4 })
    const kinds = (kind: string) =>
      c.db
        .prepare('SELECT COUNT(*) AS n FROM chat_events WHERE kind = ? AND ref = ?')
        .get(kind, key)?.n
    expect(kinds('outcome')).toBe(1)
    expect(kinds('owner_choice')).toBe(1)
    const cancelled = 'slack:C0ACME:1700000000.000600'
    logRoute(c, { key: cancelled, at: 1, how: 'thread', target: 'S1', top: ['S1'], auto: true })
    c.db.prepare("UPDATE router_log SET chosen = 'S1', chosen_at = 2 WHERE key = ?").run(cancelled)
    cancelAutoOutcome(c, cancelled, 3)
    cancelAutoOutcome(c, cancelled, 4)
    expect(
      c.db
        .prepare("SELECT COUNT(*) AS n FROM chat_events WHERE kind = 'outcome' AND ref = ?")
        .get(cancelled)?.n
    ).toBe(1)
  })
})

describe('chat events: backfill', () => {
  it('fills from the older tables once, and a second run adds nothing', () => {
    const c = core()
    const run = (sql: string): void => void c.db.prepare(sql).run()
    run(
      "INSERT INTO chat_links (session_id, parent_session_id, via, at) VALUES ('W1', 'L1', 'launch', 1)"
    )
    run(
      "INSERT INTO sessions (session_id, workspace, state, opened_at, last_activity_at, closed_at, parent_session_id) VALUES ('W1b', 'w', 'closed', 2, 3, 3, 'W1')"
    )
    run(
      "INSERT INTO journal (id, at, workspace, kind, session_id, title, needs, ref_kind, ref_id, source) VALUES ('j1', 2, 'w', 'session.handoff', 'W1b', 'Handoff', 'nobody', 'session', 'W1', 'test')"
    )
    run(
      "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('acme/w', 'acme/l1', 'acme/l2', 'W1b', 'L2', 4)"
    )
    run(
      "INSERT INTO lead_handovers (from_lead, to_lead, to_session_id, at) VALUES ('acme/l1', 'acme/l2', 'L2', 4)"
    )
    run(
      "INSERT INTO router_log (key, at, how, target, top, auto, chosen, chosen_at, outcome, outcome_at) VALUES ('slack:C0ACME:1.000001', 5, 'model', 'S1', '[\"S1\"]', 0, 'S2', 6, 'other', 6)"
    )
    run(
      "INSERT INTO router_log (key, at, how, target, top, auto) VALUES ('slack:text:1.000009', 5, 'model', 'new', '[]', 0)"
    )
    run(
      "INSERT INTO router_answer_marks (key, state, at) VALUES ('hq-intake:C0ACME:1.000001', 'routed', 5)"
    )
    run(
      "INSERT INTO router_sends (key, chat, at, refused_at, reason) VALUES ('slack:C0ACME:1.000001', 'S1', 5, 6, 'not-mine')"
    )
    run(
      "INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES ('C0ACME', '1.000002', '1.000001', 'S2', 'S2', 'approve', 7)"
    )
    run(
      "INSERT INTO router_bindings (channel, ts, thread_ts, task, chat, source, at) VALUES ('C0ACME', 'choice:1.000001', '1.000001', 'S2', 'S2', 'choice', 6)"
    )
    run(
      "INSERT INTO conversations (id, key, title, created_at, last_at) VALUES ('c1', 'slack:C0ACME:1.000001', 'Bob', 1, 7)"
    )
    run(
      "INSERT INTO conversation_messages (conversation_id, ts, direction, text, reader, at, session_id) VALUES ('c1', '1.000002', 'out', 'Hi', 'sent', 7, 'S2')"
    )
    run(
      'INSERT INTO drafts (id, kind, body, source, status, created_at, updated_at, payload) VALUES (\'d1\', \'message\', \'Thanks\', \'gate\', \'sent\', 8, 8, \'{"agent":"orca-plus","toolName":"mcp__claude_ai_Slack__slack_send_message","toolInput":{"channel_id":"C0ACME"}}\')'
    )
    run(
      'INSERT INTO inbox (id, kind, title, dedupe_key, created_at, ref_id) VALUES (\'i1\', \'hq-intake\', \'Bob\', \'hq-intake:C0ACME:1.000005\', 4, \'{"channel":"C0ACME","ts":"1.000005","threadTs":"1.000001","author":"Bob","authorSlackId":"U0BOB","text":"Can you check the order?"}\')'
    )
    // Codex r2: a plain mention's card shares the key shape — it is no reaction.
    run(
      'INSERT INTO inbox (id, kind, title, dedupe_key, created_at, ref_id) VALUES (\'i2\', \'hq-intake\', \'Bob\', \'hq-intake:C0ACME:1.000006\', 4, \'{"channel":"C0ACME","ts":"1.000006","via":"mention"}\')'
    )
    run(
      "INSERT INTO journal (id, at, workspace, kind, session_id, title, needs, source) VALUES ('j2', 9, 'w', 'session.close', 'W1b', 'Closed', 'nobody', 'test')"
    )
    run(
      "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('acme/w', 'acme/l0', 'acme/l2', 'W1b', 'L2', 4)"
    )
    c.db.exec('DROP TABLE chat_events')
    ensureChatEvents(c.db)
    expect(kinds(c)).toEqual({
      launch: 1,
      handoff: 1,
      close: 1,
      lead_move: 1,
      lead_handover: 1,
      mark: 1,
      answer_mark: 1,
      route: 2,
      outcome: 1,
      owner_choice: 1,
      router_send: 1,
      router_refusal: 1,
      send: 1,
      bind_choice: 1
    })
    // T1's finding: the marked message itself is on the event — place, author, words.
    const mark = c.db
      .prepare("SELECT thread_ts, detail FROM chat_events WHERE kind = 'mark' AND ts = '1.000005'")
      .get()
    expect(mark?.thread_ts).toBe('1.000001')
    expect(JSON.parse(String(mark?.detail))).toMatchObject({
      mark: 'intake',
      author: 'Bob',
      authorId: 'U0BOB',
      text: 'Can you check the order?'
    })
    const sends = c.db
      .prepare(
        "SELECT session_id, channel, ts, source FROM chat_events WHERE kind = 'send' ORDER BY at"
      )
      .all()
    expect(sends).toEqual([
      {
        session_id: 'S2',
        channel: 'C0ACME',
        ts: '1.000002',
        source: 'backfill:conversation_messages'
      }
    ])
    // The close is the journal's, at its time — not the session row's.
    expect(chatEventsOf(c, 'W1b').find((e) => e.kind === 'close')?.at).toBe(9)
    const before = count(c)
    c.db.exec(CHAT_EVENTS_BACKFILL)
    ensureChatEvents(c.db)
    expect(count(c)).toBe(before)
  })
})
