// Router v3 T3 (owner 03.12): waitings and bound threads follow a handoff and a Lead handover (a plan's
// new Lead, a whole team reassigned); the chain that finds a chat for an answer is closed → successor →
// Lead → the project's one live chat. Case 03.12 11:36: an answer went to the Lead that had handed its
// plan on, and that Lead passed it on again (two hops).
import { afterEach, describe, expect, it } from 'vitest'
import { recordLeadHandover } from '../orca-plus/pulse/pulse-chat-lead-moves'
import { getWaiting } from '../orca-plus/pulse/pulse-waitings'
import { answerTarget } from '../orca-plus/pulse/pulse-reply-target'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import {
  liveChatOf,
  routerBindingFor,
  bindSentMessage
} from '../orca-plus/pulse/pulse-router-graph'
import { routerWorkTarget } from '../orca-plus/pulse/pulse-router'
import {
  chatsToOpen,
  guessedLeadOf,
  handedOverTo
} from '../orca-plus/pulse/pulse-router-succession'
import { hqProjectLiveChat } from '../../shared/hq-router-succession'
import { hqRouteBySignals, type HqRouterChat, type HqRouterInput } from '../../shared/hq-router'
import type { PulseWaiting } from '../../shared/pulse-types'
import { withSendFirst } from './hq-router-auto-gate'
import { forwardHqWaitingReply, type HqReplyForwardDeps } from './hq-reply-forward'
import { passHqWaitingReply, type HqWaitingReplyPassDeps } from './hq-waiting-reply-pass'

const open: PulseCore[] = []
function core(): PulseCore {
  const c = new PulseCore(':memory:', { now: () => 1_000, newId: () => 'x' })
  open.push(c)
  return c
}
afterEach(() => {
  for (const c of open.splice(0)) {
    c.close()
  }
})

function session(
  c: PulseCore,
  id: string,
  extra: { address?: string; state?: string; project?: string; worktree?: string } = {}
): void {
  c.db
    .prepare(
      `INSERT INTO sessions (session_id, address, workspace, project, worktree_id, state, opened_at, last_activity_at, closed_at)
       VALUES (?, ?, 'w', ?, ?, ?, 1, 1, ?)`
    )
    .run(
      id,
      extra.address ?? null,
      extra.project ?? null,
      extra.worktree ?? null,
      extra.state ?? 'working',
      extra.state === 'closed' ? 5 : null
    )
}
const role = (c: PulseCore, id: string, r: string): void =>
  void c.db.prepare('INSERT INTO chat_roles (session_id, role, at) VALUES (?, ?, 1)').run(id, r)
const link = (c: PulseCore, id: string, parent: string, at = 1): void =>
  void c.db
    .prepare(
      "INSERT INTO chat_links (session_id, parent_session_id, via, at) VALUES (?, ?, 'launch', ?)"
    )
    .run(id, parent, at)
/** Addresses of one work: a launched Lead follows only within it. */
const sameWork = (id: string): string => `${id}/lead-acme-site-move`
/** The sweep's row when a plan names a new Lead (hq-session-lead-handover). */
function planHandover(c: PulseCore, from: string, to: string, at: number): void {
  c.db
    .prepare(
      `INSERT INTO journal (id, at, workspace, kind, session_id, title, needs, ref_kind, ref_id, source, dedupe_key)
       VALUES (?, ?, 'w', 'session.plan', ?, 'Lead handover', 'nobody', 'session', ?, 'test', ?)`
    )
    .run(`p-${from}-${to}`, at, from, to, `session.plan:lead-handover:${from}:${to}`)
}
function teamHandover(c: PulseCore, from: string, toAddress: string, to: string): void {
  c.db
    .prepare(
      'INSERT INTO lead_handovers (from_lead, to_lead, to_session_id, at) VALUES (?, ?, ?, 7)'
    )
    .run(from, toAddress, to)
}

describe('successors: Lead handovers', () => {
  it('a plan that names a new Lead moves the old Lead’s work on, chained', () => {
    const c = core()
    for (const id of ['L10', 'L11', 'L12']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'L10', 'L11', 10)
    planHandover(c, 'L11', 'L12', 20)
    expect(handedOverTo(c, 'L10')).toBe('L11')
    expect(liveChatOf(c, 'L10')).toBe('L12')
    expect(liveChatOf(c, 'L12')).toBe('L12')
  })

  it('a handover of a chat that was continued later still leads to the new Lead (Codex 03.12)', () => {
    const c = core()
    for (const id of ['A', 'A2', 'B']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'A', 'B', 10)
    // A's old chat was continued by A2 after it handed its team to B.
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A' WHERE session_id = 'A2'").run()
    expect(liveChatOf(c, 'A')).toBe('B')
    const d = core()
    for (const id of ['A', 'A2', 'B']) {
      session(d, id)
    }
    teamHandover(d, 'A', 'chat/lead-b', 'B')
    d.db.prepare("UPDATE sessions SET parent_session_id = 'A' WHERE session_id = 'A2'").run()
    expect(liveChatOf(d, 'A')).toBe('B')
  })

  it('a newer handover into the chain beats an older one out of it (Codex 03.12 r1)', () => {
    const c = core()
    for (const id of ['A', 'A2', 'A3', 'B']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'A', 'B', 10)
    planHandover(c, 'A2', 'A3', 20)
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A' WHERE session_id = 'A2'").run()
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A2' WHERE session_id = 'A3'").run()
    expect(liveChatOf(c, 'A')).toBe('A3')
    expect(liveChatOf(c, 'A2')).toBe('A3')
  })

  it('a Lead given chats back in its continued chat leads again (Codex 03.12 r2)', () => {
    const c = core()
    for (const id of ['A', 'A2', 'B']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'A', 'B', 10)
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A' WHERE session_id = 'A2'").run()
    // B handed the work back to A's continuation A2, not to A itself.
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'B', 'A2', 'W', 'A2', 20)"
      )
      .run()
    expect(handedOverTo(c, 'A')).toBeNull()
    expect(liveChatOf(c, 'A')).toBe('A2')
    expect(liveChatOf(c, 'A2')).toBe('A2')
  })

  it('chats back from the successor’s continuation return the plan too (Codex 04.12)', () => {
    const c = core()
    for (const id of ['A', 'A2', 'B', 'B2']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'A', 'B', 10)
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A' WHERE session_id = 'A2'").run()
    c.db.prepare("UPDATE sessions SET parent_session_id = 'B' WHERE session_id = 'B2'").run()
    // B continued as B2, and B2 gave the worker back to A2 by session id.
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'B2', 'A2', 'W', 'A2', 20)"
      )
      .run()
    expect(handedOverTo(c, 'A')).toBeNull()
    expect(liveChatOf(c, 'A')).toBe('A2')
  })

  it('a return into the continued chat beats an older handover out of the chain (Codex 03.12 r3)', () => {
    const c = core()
    for (const id of ['A', 'A2', 'A3', 'B', 'C']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'A', 'B', 10)
    planHandover(c, 'A2', 'C', 20)
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A' WHERE session_id = 'A2'").run()
    c.db.prepare("UPDATE sessions SET parent_session_id = 'A2' WHERE session_id = 'A3'").run()
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'C', 'A3', 'W', 'A3', 30)"
      )
      .run()
    expect(liveChatOf(c, 'A')).toBe('A3')
    expect(liveChatOf(c, 'A2')).toBe('A3')
  })

  it('chats back from an older successor do not undo a newer handover to another Lead (Codex 03.12 r4)', () => {
    const c = core()
    for (const id of ['A', 'B', 'C']) {
      session(c, id)
      role(c, id, 'lead')
    }
    planHandover(c, 'A', 'B', 10)
    planHandover(c, 'A', 'C', 20)
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'B', 'A', 'W', 'A', 30)"
      )
      .run()
    expect(handedOverTo(c, 'A')).toBe('C')
    expect(liveChatOf(c, 'A')).toBe('C')
  })

  it('a single chat moved to the old Lead leaves a whole-team handover in force (Codex 03.12 r5)', () => {
    const c = core()
    for (const id of ['A', 'B']) {
      session(c, id)
      role(c, id, 'lead')
    }
    teamHandover(c, 'A', 'B', 'B')
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'B', 'A', 'W', 'A', 20)"
      )
      .run()
    expect(handedOverTo(c, 'A')).toBe('B')
    expect(liveChatOf(c, 'A')).toBe('B')
  })

  it('a plan row and a whole-team handover for one move: a single chat back leaves the team handover (Codex 03.12 r6)', () => {
    const c = core()
    for (const id of ['A', 'B']) {
      session(c, id)
      role(c, id, 'lead')
    }
    teamHandover(c, 'A', 'B', 'B')
    planHandover(c, 'A', 'B', 10)
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'B', 'A', 'W', 'A', 20)"
      )
      .run()
    expect(handedOverTo(c, 'A')).toBe('B')
    expect(liveChatOf(c, 'A')).toBe('B')
  })

  it('a dry-run plan row («Would start…») moves nothing', () => {
    const c = core()
    session(c, 'L1')
    c.db
      .prepare(
        `INSERT INTO journal (id, at, workspace, kind, session_id, title, needs, ref_kind, ref_id, source, dedupe_key)
         VALUES ('d', 5, 'w', 'session.plan', 'L1', 'Would start', 'nobody', 'session', 'L9', 'test', 'other')`
      )
      .run()
    expect(liveChatOf(c, 'L1')).toBe('L1')
  })

  it('a whole team reassigned follows by the old Lead’s address or id', () => {
    const c = core()
    session(c, 'A', { address: 'chat/lead-acme' })
    session(c, 'B', { address: 'chat/lead-acme-2' })
    teamHandover(c, 'chat/lead-acme', 'chat/lead-acme-2', 'B')
    expect(liveChatOf(c, 'A')).toBe('B')
    const d = core()
    session(d, 'A')
    session(d, 'B')
    teamHandover(d, 'A', 'chat/lead-acme-2', 'B')
    expect(liveChatOf(d, 'A')).toBe('B')
  })

  it('launch, plan handover and reassign chain together and never loop', () => {
    const c = core()
    for (const id of ['L1', 'L2', 'L3']) {
      session(c, id, { address: sameWork(id) })
      role(c, id, 'lead')
    }
    link(c, 'L2', 'L1')
    planHandover(c, 'L2', 'L3', 5)
    teamHandover(c, 'L3', 'chat/x', 'L1')
    // L3 handed its team back to L1: L1 leads, from every chat of the loop.
    for (const from of ['L1', 'L2', 'L3']) {
      expect(liveChatOf(c, from)).toBe('L1')
    }
    // A Lead launched by A that handed its team back to A: A leads, from either side.
    const e = core()
    for (const id of ['A', 'B']) {
      session(e, id, { address: sameWork(id) })
      role(e, id, 'lead')
    }
    link(e, 'B', 'A')
    teamHandover(e, sameWork('B'), sameWork('A'), 'A')
    expect(liveChatOf(e, 'A')).toBe('A')
    expect(liveChatOf(e, 'B')).toBe('A')
    const d = core()
    for (const id of ['L1', 'L2', 'L3']) {
      session(d, id, { address: sameWork(id) })
      role(d, id, 'lead')
    }
    link(d, 'L2', 'L1')
    planHandover(d, 'L2', 'L3', 10)
    expect(liveChatOf(d, 'L1')).toBe('L3')
  })

  it('a recorded handover wins over a Lead it launched; a Lead given chats back leads again', () => {
    const c = core()
    for (const id of ['A', 'B', 'C']) {
      session(c, id, { address: sameWork(id) })
      role(c, id, 'lead')
    }
    link(c, 'C', 'A')
    planHandover(c, 'A', 'B', 10)
    expect(liveChatOf(c, 'A')).toBe('B')
    c.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'B', 'A', 'W', 'A', 20)"
      )
      .run()
    expect(handedOverTo(c, 'A')).toBeNull()
    // A chat moved to A from someone else does not undo A → B.
    const d = core()
    session(d, 'A')
    session(d, 'B')
    planHandover(d, 'A', 'B', 10)
    d.db
      .prepare(
        "INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'none', 'A', 'W', 'A', 20)"
      )
      .run()
    expect(handedOverTo(d, 'A')).toBe('B')
  })

  it('a Lead launched for other work follows nothing by itself; the closed Lead’s is a guess', () => {
    const c = core()
    session(c, 'A', { address: 'chat/lead-acme-site-move' })
    session(c, 'same', { address: 'chat/lead-acme-site-move-2' })
    session(c, 'desk', { address: 'chat/lead-acme-help-desk' })
    session(c, 'shop', { address: 'chat/lead-acme-new-shop' })
    c.db.exec("UPDATE sessions SET workspace = '_all'")
    for (const id of ['A', 'same', 'desk', 'shop']) {
      role(c, id, 'lead')
    }
    link(c, 'desk', 'A', 2)
    link(c, 'shop', 'A', 3)
    // Open: its answers stay with it. Closed: the last Lead it launched is offered.
    expect(liveChatOf(c, 'A')).toBe('A')
    expect(guessedLeadOf(c, 'A')).toBeNull()
    c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'A'")
    expect(liveChatOf(c, 'A')).toBe('A')
    expect(guessedLeadOf(c, 'A')).toBe('shop')
    // One of the same work, launched earlier, comes first, as a guess and once its role is recorded.
    link(c, 'same', 'A', 1)
    c.db.exec("DELETE FROM chat_roles WHERE session_id = 'same'")
    expect(guessedLeadOf(c, 'A')).toBe('same')
    role(c, 'same', 'lead')
    expect(liveChatOf(c, 'A')).toBe('same')
    // Some chats moved to a Lead of other work do not make it the successor.
    c.db.exec(
      "DELETE FROM chat_links WHERE session_id = 'same'; INSERT INTO chat_lead_moves (chat, from_lead, to_lead, session_id, to_session_id, at) VALUES ('W', 'A', 'desk', 'W', 'desk', 20)"
    )
    expect(liveChatOf(c, 'A')).toBe('A')
  })

  it('a Lead launched for another part of the work is a guess, unless its handover is recorded', () => {
    const c = core()
    session(c, 'A', { address: 'chat/lead-acme-site-move-billing' })
    session(c, 'B', { address: 'chat/lead-acme-site-move-search' })
    c.db.exec("UPDATE sessions SET workspace = '_all'")
    role(c, 'A', 'lead')
    role(c, 'B', 'lead')
    link(c, 'B', 'A')
    expect(liveChatOf(c, 'A')).toBe('A')
    expect(guessedLeadOf(c, 'A')).toBeNull()
    c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'A'")
    expect(liveChatOf(c, 'A')).toBe('A')
    expect(guessedLeadOf(c, 'A')).toBe('B')
    c.db.exec(
      "UPDATE sessions SET address = 'chat/lead-acme-site-move-billing-prodolzhi-po' WHERE session_id = 'B'"
    )
    expect(liveChatOf(c, 'A')).toBe('B')
    c.db.exec(
      "UPDATE sessions SET address = 'chat/lead-acme-site-move-search' WHERE session_id = 'B'"
    )
    planHandover(c, 'A', 'B', 5)
    expect(liveChatOf(c, 'A')).toBe('B')
  })

  it('a number at the end is a copy only when every address before it exists', () => {
    const c = core()
    for (const [id, address] of [
      ['T90', 'chat/lead-fix-dev-90'],
      ['T91', 'chat/lead-fix-dev-91']
    ]) {
      session(c, id, { address })
      role(c, id, 'lead')
    }
    link(c, 'T91', 'T90')
    expect(liveChatOf(c, 'T90')).toBe('T90')
    session(c, 'T', { address: 'chat/lead-fix-dev' })
    expect(liveChatOf(c, 'T90')).toBe('T90')
    c.db.exec(`UPDATE sessions SET address = 'chat/lead-fix-dev-2' WHERE session_id = 'T90';
      UPDATE sessions SET address = 'chat/lead-fix-dev-3' WHERE session_id = 'T91'`)
    expect(liveChatOf(c, 'T90')).toBe('T91')
  })

  it('a whole-team handover back undoes the plan’s handover when no chat was left to move', () => {
    const c = core()
    session(c, 'A')
    session(c, 'B', { address: 'chat/B' })
    planHandover(c, 'A', 'B', 5)
    expect(handedOverTo(c, 'A')).toBe('B')
    recordLeadHandover(c, { fromLead: 'chat/B', toLead: 'chat/A', toSessionId: 'A', at: 7 })
    expect(handedOverTo(c, 'A')).toBeNull()
    expect(liveChatOf(c, 'B')).toBe('A')
    // Another team B takes over later does not bring the plan's handover back.
    recordLeadHandover(c, { fromLead: 'chat/D', toLead: 'chat/B', toSessionId: 'B', at: 8 })
    expect(handedOverTo(c, 'A')).toBeNull()
    // It does not undo a newer plan.
    c.db.exec("UPDATE journal SET at = 9 WHERE ref_id = 'B'")
    expect(handedOverTo(c, 'A')).toBe('B')
  })

  it('a Lead launched without a role is a guess by its address, never the recorded successor', () => {
    const c = core()
    session(c, 'A', { address: 'chat/lead-acme-site-move', state: 'closed' })
    session(c, 'B', { address: 'chat/lead-acme-site-move-go-on-2', state: 'closed' })
    session(c, 'C', { address: 'chat/lead-acme-site-move-3' })
    session(c, 'worker', { address: 'chat/w-acme-site-move' })
    session(c, 'other', { address: 'chat/lead-acme-help-desk' })
    role(c, 'A', 'lead')
    role(c, 'C', 'lead')
    link(c, 'B', 'A')
    link(c, 'C', 'B')
    link(c, 'worker', 'C')
    link(c, 'other', 'C')
    // Outside HQ an address says nothing.
    expect(guessedLeadOf(c, 'A')).toBeNull()
    c.db.exec("UPDATE sessions SET workspace = '_all'")
    expect(liveChatOf(c, 'A')).toBe('A')
    expect(guessedLeadOf(c, 'A')).toBe('C')
    // An open recorded chat, or a chain of closed ones, leaves nothing to guess.
    expect(guessedLeadOf(c, 'C')).toBeNull()
    c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'C'")
    expect(guessedLeadOf(c, 'A')).toBe('other')
    c.db.exec("UPDATE sessions SET state = 'closed' WHERE session_id = 'other'")
    expect(guessedLeadOf(c, 'A')).toBeNull()
  })

  it('a thread bound to the old Lead goes to the Lead carrying the plan now', () => {
    const c = core()
    session(c, 'L10')
    session(c, 'L11')
    role(c, 'L10', 'lead')
    role(c, 'L11', 'lead')
    bindSentMessage(c, { channel: 'DANN', ts: '1.0', threadTs: null, sender: 'L10', at: 1 })
    planHandover(c, 'L10', 'L11', 10)
    expect(
      routerBindingFor(c, { channel: 'DANN', threadTs: '1.0', linked: null, at: 20 })?.chat
    ).toBe('L11')
  })
})

it('«Open chat» tries the live continuation, then the closed chat with its own workspace (T8)', () => {
  const c = core()
  session(c, 'old', { state: 'closed', worktree: 'wt-old' })
  session(c, 'next', { worktree: 'wt-next' })
  teamHandover(c, 'old', 'x/next', 'next')
  expect(chatsToOpen(c, 'old')).toEqual([
    { sessionId: 'next', worktreeId: 'wt-next', guessed: false },
    { sessionId: 'old', worktreeId: 'wt-old', guessed: false }
  ])
  c.db
    .prepare("UPDATE sessions SET state = 'closed', closed_at = 9 WHERE session_id = 'next'")
    .run()
  expect(chatsToOpen(c, 'old').map((chat) => chat.sessionId)).toEqual(['next', 'old'])
  expect(chatsToOpen(c, 'unknown')).toEqual([
    { sessionId: 'unknown', worktreeId: null, guessed: false }
  ])
})

describe('the chain: closed → successor → Lead → the project’s live chat', () => {
  it('the work target names its place only when the work and its Lead are closed', () => {
    const c = core()
    session(c, 'W', { state: 'closed', project: 'acme', worktree: 'r::wt1' })
    session(c, 'L', { state: 'closed' })
    role(c, 'L', 'lead')
    link(c, 'W', 'L')
    expect(routerWorkTarget(c, 'W')).toMatchObject({
      chat: null,
      lead: null,
      place: { project: 'acme', worktreeId: 'r::wt1' }
    })
    c.db
      .prepare("UPDATE sessions SET state = 'working', closed_at = NULL WHERE session_id = 'L'")
      .run()
    expect(routerWorkTarget(c, 'W').lead).toBe('L')
    expect(routerWorkTarget(c, 'W').place).toBeUndefined()
  })

  it('the project’s live chat: its worktree first, one only, never a chat already tried', () => {
    const chats = [
      { sessionId: 'a', project: 'acme', worktreeId: 'wt1' },
      { sessionId: 'b', project: 'acme', worktreeId: 'wt2' },
      { sessionId: 'c', project: 'bob', worktreeId: 'wt3' }
    ]
    expect(hqProjectLiveChat(chats, { project: 'acme', worktreeId: 'wt1' })?.sessionId).toBe('a')
    expect(hqProjectLiveChat(chats, { project: 'acme', worktreeId: 'wt9' })).toBeNull()
    expect(hqProjectLiveChat(chats, { project: 'acme' }, ['b'])?.sessionId).toBe('a')
    expect(hqProjectLiveChat(chats, { project: 'bob' })?.sessionId).toBe('c')
    expect(hqProjectLiveChat(chats, { project: null })).toBeNull()
    // A waiting for project bob asked from acme's worktree stays in bob.
    expect(hqProjectLiveChat(chats, { project: 'bob', worktreeId: 'wt1' })?.sessionId).toBe('c')
  })

  const chat = (id: string, extra: Partial<HqRouterChat> = {}): HqRouterChat => ({
    sessionId: id,
    title: `«${id}»`,
    project: 'acme',
    repoId: null,
    worktreeId: null,
    role: null,
    leadId: null,
    taskRef: null,
    lastReport: null,
    waitsOnAuthor: [],
    lastActivityAt: 1,
    state: 'open',
    ...extra
  })
  const input = (chats: HqRouterChat[]): HqRouterInput => ({
    text: 'ok, done',
    author: 'Ann',
    venue: 'Slack DM',
    crumb: {
      chat: null,
      lead: null,
      chatTitle: 'fix',
      place: { project: 'acme', worktreeId: null }
    },
    boundChat: null,
    history: [],
    chats,
    now: 10
  })

  it('a 👾 whose work and Lead closed goes to the project’s one open chat, never by itself', () => {
    const route = hqRouteBySignals(input([chat('p1'), chat('x', { project: 'bob' })]))
    expect(route).toMatchObject({ target: 'p1', how: 'crumb', auto: false, autoClass: null })
    // A guess by project waits for the owner's «Send»: no send-first.
    expect(withSendFirst(route!, true, {}).sendFirst).toBeUndefined()
    const bound = hqRouteBySignals({ ...input([chat('p1'), chat('b1')]), boundChat: 'b1' })
    expect(bound?.target).toBe('b1')
    expect(hqRouteBySignals(input([chat('p1'), chat('p2')]))?.target).not.toBe('p1')
    expect(hqRouteBySignals(input([chat('p1', { state: 'done' })]))?.how).not.toBe('crumb')
  })

  const waiting = (extra: Partial<PulseWaiting> = {}): PulseWaiting =>
    ({
      id: 'w1',
      direction: 'on-them',
      status: 'open',
      title: 'Phone hours',
      project: 'acme',
      worktreeId: null,
      personId: null,
      agentSessionId: 'L10',
      reply: 'Sun–Thu',
      replyAuthor: 'Ann',
      replyTs: '2.0',
      replyLink: null,
      repliedAt: 5,
      replyDeliveredAt: null,
      ...extra
    }) as PulseWaiting

  function forward(over: Partial<HqReplyForwardDeps>): HqReplyForwardDeps & { sent: string[] } {
    const sent: string[] = []
    return {
      sent,
      mechanical: () => true,
      pass: async () => ({ ok: false, reason: 'chat-closed', liveSessionId: 'L11' }),
      liveChat: (id) => id,
      leadOf: () => null,
      deliver: async (id) => {
        sent.push(id)
        return true
      },
      reopen: async () => {
        sent.push('wake')
        return true
      },
      markDelivered: () => undefined,
      chatName: (id) => id,
      journal: () => undefined,
      now: () => 10,
      ...over
    }
  }

  it('the successor closed: its Lead takes the answer first; the asker is woken if the Lead refuses', async () => {
    const toLead = forward({ leadOf: () => 'BOSS' })
    expect(await forwardHqWaitingReply(toLead, waiting())).toBe('to-lead')
    expect(toLead.sent).toEqual(['BOSS'])

    const refusing = forward({ leadOf: () => 'BOSS' })
    const woken = {
      ...refusing,
      deliver: async (id: string) => {
        refusing.sent.push(id)
        return false
      }
    }
    expect(await forwardHqWaitingReply(woken, waiting())).toBe('woken')
    expect(refusing.sent).toEqual(['BOSS', 'wake'])

    const noWake = async (): Promise<boolean> => false
    const none = forward({ reopen: noWake })
    expect(await forwardHqWaitingReply(none, waiting())).toBe('kept')
    expect(none.sent).toEqual([])
  })

  it('records the chat the answer reached, not the asker (owner 09.12: its 🤖 / ✅)', async () => {
    const to: (string | undefined)[] = []
    const markDelivered = (_id: string, _ts?: string, _skipped?: boolean, chat?: string) =>
      void to.push(chat)
    await forwardHqWaitingReply(
      forward({
        markDelivered,
        reopen: async () => false,
        leadOf: (id) => (id === 'L11' ? 'BOSS' : null)
      }),
      waiting()
    )
    await forwardHqWaitingReply(forward({ markDelivered, reopen: async () => false }), waiting())
    await forwardHqWaitingReply(forward({ markDelivered }), waiting())
    expect(to).toEqual(['BOSS', 'L11'])
  })

  it('a new chat from the handoff only after the asker, its Lead; it is named (T14)', async () => {
    const order: string[] = []
    const replace = async (): Promise<string | null> => {
      order.push('replace')
      return 'NEW1'
    }
    const reopen = async (): Promise<boolean> => {
      order.push('reopen')
      return false
    }
    const toLead = forward({ reopen, replace, leadOf: (id) => (id === 'L11' ? 'BOSS' : null) })
    expect(await forwardHqWaitingReply(toLead, waiting())).toBe('to-lead')
    expect(order).toEqual([])
    expect(toLead.sent).toEqual(['BOSS'])

    order.length = 0
    const to: (string | undefined)[] = []
    const rows: { sessionId: string | null; title: string }[] = []
    const replaced = forward({
      reopen,
      replace,
      markDelivered: (_id, _ts, _skipped, chat) => void to.push(chat),
      journal: (input) => void rows.push(...input)
    })
    expect(await forwardHqWaitingReply(replaced, waiting())).toBe('replaced')
    expect(order).toEqual(['reopen', 'replace'])
    expect(to).toEqual(['NEW1'])
    expect(rows).toHaveLength(1)
    expect(rows[0].sessionId).toBe('NEW1')
    expect(rows[0].title).toContain('ушло: NEW1')

    const nothing = forward({ reopen, replace: async () => null })
    expect(await forwardHqWaitingReply(nothing, waiting())).toBe('kept')
  })

  it('the asker closed, its Lead open, cold handoff on: the Lead gets it, no cold chat starts (T14b)', async () => {
    const cold: string[] = []
    const coldHandoff = async (request: { sessionId: string }): Promise<string | null> => {
      cold.push(request.sessionId)
      return 'COLD1'
    }
    const passDeps = {
      listOpen: () => [waiting()],
      // The asker is closed: a plain delivery to it fails.
      deliver: async () => false,
      liveChat: (id: string) => id,
      markDelivered: () => undefined,
      // The live wiring once handed this to a pass; a pass has no such step any more (Codex 11.12).
      coldHandoff
    }
    // @ts-expect-error a pass starts no chat: coldHandoff is not one of its deps
    const typed: HqWaitingReplyPassDeps = { ...passDeps, coldHandoff }
    const order: string[] = []
    const deps = forward({
      pass: (id, ts, prompt) => passHqWaitingReply(typed, id, ts, prompt),
      reopen: async () => {
        order.push('reopen')
        return false
      },
      leadOf: (id) => (id === 'L10' ? 'BOSS' : null),
      replace: async () => {
        order.push('replace')
        return 'NEW1'
      }
    })
    expect(await forwardHqWaitingReply(deps, waiting())).toBe('to-lead')
    expect(deps.sent).toEqual(['BOSS'])
    expect(order).toEqual([])
    expect(cold).toEqual([])
  })
})

it('will not forward an answer across rooms, into a fork or after its question closed', () => {
  const c = core()
  for (const id of ['a', 'b', 'c']) {
    session(c, id)
  }
  c.db
    .prepare(
      "INSERT INTO waitings(id,direction,title,source,status,created_at,agent_session_id,reply_ts,replied_at,reply) VALUES('q','on-them','Build','agent','open',1,'a','2',2,'Ready')"
    )
    .run()
  c.db.prepare("UPDATE sessions SET parent_session_id='a' WHERE session_id='b'").run()
  expect(answerTarget(c, 'q', '2')).toBeNull()
  c.db.prepare("INSERT INTO hq_questions VALUES ('q','chat:a','a','w',0)").run()
  expect(answerTarget(c, 'q', '2')?.sessionId).toBe('b')
  c.db.prepare("UPDATE sessions SET workspace='personal' WHERE session_id='b'").run()
  expect(answerTarget(c, 'q', '2')).toBeNull()
  c.db
    .prepare(
      "UPDATE sessions SET workspace='w',parent_session_id='a' WHERE session_id IN ('b','c')"
    )
    .run()
  expect(answerTarget(c, 'q', '2')).toBeNull()
  c.db.prepare('UPDATE sessions SET parent_session_id=NULL').run()
  c.db.prepare("UPDATE hq_questions SET room=NULL, ambiguous=1 WHERE question='q'").run()
  expect(answerTarget(c, 'q', '2')).toMatchObject({ sessionId: 'a', sameSessionOnly: true })
  c.db.prepare("UPDATE waitings SET agent_session_id='b'").run()
  expect(answerTarget(c, 'q', '2')).toBeNull()
  c.db.prepare("UPDATE waitings SET agent_session_id='a'").run()
  c.db.prepare("UPDATE waitings SET status='resolved'").run()
  expect(answerTarget(c, 'q', '2')).toBeNull()
})

it('keeps a waiting reserved through recovery and stops if the owner handled it while reopening', async () => {
  const c = core()
  session(c, 'sender')
  c.db
    .prepare(
      "INSERT INTO waitings(id,direction,title,source,status,created_at,agent_session_id,reply_ts,replied_at,reply) VALUES('q','on-them','Build','agent','open',1,'sender','2',2,'Ready')"
    )
    .run()
  const wait = getWaiting(c, 'q')!
  let current = true
  const reached: string[] = []
  const deps: HqReplyForwardDeps = {
    mechanical: () => true,
    pass: async () => ({ ok: false, reason: 'chat-closed' }),
    liveChat: (id) => id,
    chatName: (id) => id,
    canRecover: () => current,
    leadOf: () => null,
    now: () => 10,
    markDelivered: () => {},
    journal: () => {},
    deliver: async (id) => {
      reached.push(id)
      return true
    },
    reopen: async () => {
      const other = await passHqWaitingReply(
        { listOpen: () => [wait], deliver: async () => true, markDelivered: () => {} },
        'q',
        '2'
      )
      expect(other.ok).toBe(false)
      current = false
      return false
    }
  }
  expect(await forwardHqWaitingReply(deps, wait)).toBe('kept')
  expect(reached).toEqual([])
})
