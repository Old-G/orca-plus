import type { ReviewCommand } from '../../../shared/hq-work-review'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { PulseCore } from './pulse-core'
import { parseBoardLabels } from '../../hq-today/hq-board-labels'
import { listChatLinks } from './pulse-chat-links'
import { syncWorks } from './pulse-works'
import { answerEdited, answerTarget } from './pulse-reply-target'
import { addInboxItem, markInboxDone } from './pulse-inbox'
import { recordJournal } from './pulse-journal'
import {
  moveOpenWaitingsToChat,
  addWaiting,
  listWaitings,
  recordWaitingReply,
  markWaitingReplyDelivered
} from './pulse-waitings'
import { headquarters } from './pulse-headquarters'
import { pulseRouter } from './pulse-router'
import { passHqWaitingReply } from '../../hq-today/hq-waiting-reply-pass'
import { readWorkSnapshot, reviewWork } from './pulse-headquarters-snapshot'
import { ownerNeed, readHeadquarters, workStatus } from '../../../shared/hq-headquarters'

const lead = 'aaaaaaaa-1111-2222-3333-444444444444'
function seed(core: PulseCore, session: string, room: string, parent: string | null = null) {
  core.db
    .prepare(`INSERT INTO sessions (session_id, project, workspace, state, opened_at,last_activity_at,parent_session_id)
  VALUES (?,'store',?,'working',1,1,?)`)
    .run(session, room, parent)
}
function plan(key: string) {
  return {
    key,
    path: `${key}.md`,
    text: `# Audit\nLead chat: (${
      lead
    })\n| # | Task | Status |\n|--|--|--|\n| T1 | Validate | TODO |`,
    mtime: 1,
    fileId: '1:2:3'
  }
}
it('retains the question and both answers through close, restart, edit, rename and succession', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-work-'))
  const path = join(dir, 'pulse.db')
  let core = new PulseCore(path)
  try {
    seed(core, lead, 'work')
    seed(core, 'neighbor', 'work')
    syncWorks(core, [plan('before')])
    const before = headquarters(core, 'work').cards[0]
    const q = addWaiting(core, {
      direction: 'on-them',
      title: 'Check?',
      source: 'agent',
      agentSessionId: lead
    })
    core.db.prepare("UPDATE sessions SET state='closed' WHERE session_id=?").run(lead)
    core.close()
    core = new PulseCore(path)
    for (const [ts, body] of [
      ['101', 'yes'],
      ['102', 'pending'],
      ['102', 'fixed'],
      ['101', 'yes']
    ]) {
      recordWaitingReply(core, q.id, { ts, text: body, author: 'QA', keepUnread: true })
    }
    syncWorks(core, [plan('after')])
    const snapshot = readHeadquarters(headquarters(core, 'work'))
    expect(snapshot?.cards).toHaveLength(1)
    expect(snapshot?.cards[0]).toMatchObject({
      workId: before.workId,
      lead,
      closed: true,
      plan: 'after',
      next: 'T1 · Validate · TODO',
      questions: [
        {
          id: q.id,
          pending: true,
          answers: [
            { text: 'yes', correction: false },
            { text: 'pending', correction: false },
            { text: 'fixed', correction: true }
          ]
        }
      ]
    })
    expect(headquarters(core, 'personal').cards).toEqual([])
    seed(core, 'continued', 'work', lead)
    expect(headquarters(core, 'work').cards[0]).toMatchObject({
      workId: before.workId,
      lead: 'continued',
      closed: false
    })
    seed(core, 'fork', 'work', lead)
    expect(headquarters(core, 'work').cards[0]).toMatchObject({ review: true, lead: null })
  } finally {
    core.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
it('binds an indexed title only to an unambiguous continuation in the plan room', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    syncWorks(core, [{ ...plan('a'), mtime: Date.now() }])
    seed(core, 'next', 'work', lead)
    expect(listChatLinks(core, 'private').leadTitles).toEqual([])
    expect(listChatLinks(core, 'work').leadTitles).toEqual([
      { sessionId: 'next', workspace: 'work', title: 'Audit' }
    ])
    seed(core, 'other', 'private', 'next')
    expect(listChatLinks(core, 'work').leadTitles).toEqual([])
  } finally {
    core.close()
  }
})
it('keeps an ambiguous question separate and never copies mail into answer history', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    syncWorks(core, [plan('a'), { ...plan('b'), fileId: 'another' }])
    const q = addWaiting(core, {
      direction: 'on-them',
      title: 'Secret subject',
      source: 'agent',
      sourceRef: 'slack:gmail:1',
      agentSessionId: lead
    })
    recordWaitingReply(core, q.id, { ts: '1', text: 'Secret body', author: 'QA' })
    const snapshot = headquarters(core, 'work')
    expect(snapshot.cards).toHaveLength(3)
    expect(snapshot.cards.find((c) => c.questions.length)).toMatchObject({
      lead: null,
      review: true
    })
    expect(JSON.stringify(snapshot)).not.toContain('Secret')
    expect(core.db.prepare('SELECT * FROM hq_answers').all()).toEqual([])
  } finally {
    core.close()
  }
})

it('fences stale checkouts, repeat clicks and late results across a two-project handoff', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    syncWorks(core, [plan('release')])
    const current = () => headquarters(core, 'work').cards[0]
    const card = current()
    const command = (action: ReviewCommand['action'], note: string) => ({
      workId: card.workId,
      room: 'work',
      token: current().result?.token,
      action,
      note
    })
    const first = command('accept', 'Check checkout only')
    expect(reviewWork(core, first)).toBe(true)
    expect(reviewWork(core, first)).toBe(false)
    const late = command('report', 'old attempt')
    seed(core, 'successor', 'work', lead)
    core.db.prepare("UPDATE sessions SET project='inventory' WHERE session_id='successor'").run()
    expect(reviewWork(core, late)).toBe(false)
    expect(current()).toMatchObject({
      project: 'inventory',
      lead: 'successor',
      result: { stale: true }
    })
    expect(reviewWork(core, command('revise', 'Transfer to inventory'))).toBe(true)
    expect(reviewWork(core, command('accept', 'Validate stock only'))).toBe(true)
    expect(reviewWork(core, command('verify', ''))).toBe(false)
    expect(reviewWork(core, command('report', 'inventory test 4 passed'))).toBe(true)
    const verify = command('verify', '')
    expect(reviewWork(core, verify)).toBe(true)
    expect(reviewWork(core, verify)).toBe(false)
    expect(reviewWork(core, late)).toBe(false)
    expect(current().result).toMatchObject({
      phase: 'verified',
      attempt: 2,
      evidence: 'inventory test 4 passed'
    })
  } finally {
    core.close()
  }
})

it('reads linked activity and changes in plan progress without copying the thread text', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    const file = plan('progress')
    syncWorks(core, [file])
    const q = addWaiting(core, {
      direction: 'on-them',
      title: 'Question',
      source: 'agent',
      agentSessionId: lead
    })
    core.db
      .prepare(
        "INSERT INTO conversations(id,key,title,created_at,last_at) VALUES('link','clickup:example','Example',1,1)"
      )
      .run()
    core.db.prepare("UPDATE waitings SET conversation_id='link' WHERE id=?").run(q.id)
    core.db
      .prepare(
        "INSERT INTO conversation_messages(conversation_id,ts,direction,text,reader,at) VALUES('link','99','in','private text','clickup',?)"
      )
      .run(q.createdAt + 5)
    syncWorks(core, [{ ...file, text: file.text.replace('TODO', 'DONE') }])
    const current = headquarters(core, 'work').cards[0]
    expect(current).toMatchObject({
      finished: 1,
      total: 1,
      previous: { finished: 0, total: 1 },
      questions: [{ source: 'clickup', observedAt: q.createdAt + 5 }]
    })
    expect(JSON.stringify(current)).not.toContain('private text')
  } finally {
    core.close()
  }
})

it('refreshes the scoped snapshot after writes from either Pulse connection', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-read-'))
  const path = join(dir, 'pulse.db')
  const a = new PulseCore(path)
  const b = new PulseCore(path)
  try {
    seed(a, lead, 'work')
    const file = plan('checkout')
    syncWorks(a, [file])
    expect(readWorkSnapshot(a, 'work').cards[0].finished).toBe(0)
    syncWorks(b, [{ ...file, text: file.text.replace('TODO', 'DONE') }])
    expect(readWorkSnapshot(a, 'work').cards[0].finished).toBe(1)
    syncWorks(a, [file])
    expect(readWorkSnapshot(a, 'work').cards[0].finished).toBe(0)
    expect(readWorkSnapshot(a, 'personal').cards).toEqual([])
  } finally {
    b.close()
    a.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('restricts review handover to an unambiguous same-room member and invalidates the previous attempt', () => {
  const core = new PulseCore(':memory:')
  try {
    const worker = 'bbbbbbbb-1111-2222-3333-444444444444'
    seed(core, lead, 'work')
    seed(core, worker, 'work')
    core.db
      .prepare("UPDATE sessions SET worktree_id='folder:inventory' WHERE session_id=?")
      .run(worker)
    seed(core, 'other', 'personal')
    core.db.prepare("UPDATE sessions SET project='stock' WHERE session_id=?").run(worker)
    const file = plan('stock')
    file.text = `Lead chat: (${lead})\n| # | Chat | Status |\n|---|---|---|\n| T1 | ${worker} | TODO |`
    syncWorks(core, [file])
    const before = headquarters(core, 'work').cards[0]
    expect(before.related).toEqual([
      { sessionId: worker, worktreeId: 'folder:inventory', label: 'stock · bbbbbbbb' }
    ])
    const transfer = {
      workId: before.workId,
      room: 'work',
      token: before.result?.token,
      action: 'revise',
      note: 'Check the other project'
    }
    expect(reviewWork(core, { ...transfer, successor: 'other' })).toBe(false)
    expect(reviewWork(core, { ...transfer, successor: worker })).toBe(true)
    expect(reviewWork(core, { ...transfer, action: 'accept' })).toBe(false)
    syncWorks(core, [file])
    expect(headquarters(core, 'work').cards[0]).toMatchObject({
      workId: before.workId,
      lead: worker,
      project: 'stock',
      result: { phase: 'proposed', attempt: 2, stale: false }
    })
  } finally {
    core.close()
  }
})

it('keeps a legacy unread answer ahead of a new one and withholds the stale send after an edit', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    syncWorks(core, [plan('migration')])
    core.db
      .prepare(`INSERT INTO waitings(id,direction,title,source,status,created_at,agent_session_id,reply,reply_ts,replied_at)
      VALUES ('q','on-them','Check results','clickup','open',1,?,'First','101',2)`)
      .run(lead)
    const read = () => headquarters(core, 'work').cards[0].questions[0]
    recordWaitingReply(core, 'q', { text: 'Second', ts: '102', author: 'QA', keepUnread: true })
    expect(read()).toMatchObject({
      pending: true,
      pendingTs: '101',
      answers: [{ text: 'First' }, { text: 'Second' }]
    })
    markWaitingReplyDelivered(core, 'q', '101', true)
    expect(read().pendingTs).toBe('102')
    recordWaitingReply(core, 'q', { text: 'Correction', ts: '102', author: 'QA' })
    expect(read().pendingTs).toBeUndefined()
    expect(answerTarget(core, 'q', '102')).toBeNull()
    expect(read().answers.map((a) => a.text)).toEqual(['First', 'Second', 'Correction'])
  } finally {
    core.close()
  }
})

it('keeps the original question through an explicit handoff, restart and later fork', () => {
  const dir = mkdtempSync(join(tmpdir(), 'board-handoff-'))
  const path = join(dir, 'pulse.db')
  let core = new PulseCore(path)
  try {
    seed(core, lead, 'work')
    syncWorks(core, [plan('build')])
    const q = addWaiting(core, {
      direction: 'on-them',
      title: 'Build result?',
      source: 'agent',
      agentSessionId: lead,
      worktreeId: 'old-tree',
      paneKey: 'old-pane'
    })
    seed(core, 'continued', 'work', lead)
    core.db.prepare("UPDATE sessions SET worktree_id='new-tree' WHERE session_id='continued'").run()
    const moved = moveOpenWaitingsToChat(core, lead, 'continued')
    core.close()
    core = new PulseCore(path)
    recordWaitingReply(core, q.id, { ts: '4.1', text: 'Ready', author: 'QA' })
    expect(answerTarget(core, q.id, '4.1')).toMatchObject({
      sessionId: 'continued',
      memory: expect.stringContaining('T1 · Validate · TODO')
    })
    expect(moved).toMatchObject([{ worktreeId: 'new-tree', paneKey: null }])
    expect(headquarters(core, 'work').cards[0]?.questions[0]?.asker).toBe('continued')
    seed(core, 'fork', 'work', lead)
    expect(answerTarget(core, q.id, '4.1')).toBeNull()
  } finally {
    core.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rejects a review from a phone after the same chat moves to a different workspace', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    const move = core.db.prepare('UPDATE sessions SET worktree_id=? WHERE session_id=?')
    move.run('folder:one', lead)
    syncWorks(core, [plan('build')])
    const card = headquarters(core, 'work').cards[0]
    const approve = {
      workId: card.workId,
      room: 'work',
      token: card.result?.token,
      action: 'accept',
      note: 'First folder only'
    }
    move.run('folder:two', lead)
    expect(reviewWork(core, approve)).toBe(false)
    expect(headquarters(core, 'work').cards[0].result?.version).toBe(0)
  } finally {
    core.close()
  }
})

it('applies the project display label in its own room without renaming the plan', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    syncWorks(core, [{ ...plan('2026-01-05-store-sync'), mtime: Date.now() }])
    const labels = parseBoardLabels(
      {
        work: { store: { label: 'Store', aliases: ['Shop'], plans: { store: 'Catalog' } } },
        personal: { games: { label: 'Private', aliases: ['Game'], plans: { store: 'Other' } } }
      },
      'work'
    )
    const result = listChatLinks(core, 'work', labels)
    expect(result.projectLabels).toEqual({ store: 'Store' })
    expect(result.projectAliases).toEqual({ store: ['Shop'] })
    expect(result.leadTitles).toEqual([
      { sessionId: lead, workspace: 'work', project: 'store', title: 'Audit', label: 'Catalog' }
    ])
    core.db.prepare("UPDATE works SET state='done' WHERE key=?").run('2026-01-05-store-sync')
    expect(listChatLinks(core, 'work', labels).leadTitles).toEqual([
      { ...result.leadTitles?.[0], displayOnly: true }
    ])
    expect(listChatLinks(core, 'other', labels).leadTitles).toEqual([])
    core.db.prepare("UPDATE sessions SET state='closed' WHERE session_id=?").run(lead)
    expect(listChatLinks(core, 'work', labels).leadTitles).toEqual([])
  } finally {
    core.close()
  }
})

it('marks an owner question live only while its own bell card is open', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    const asks = [
      { refKind: 'draft', refId: 'draft-1' },
      { refKind: 'waiting', refId: 'wait-1' },
      { refKind: 'draft', refId: 'draft-2' },
      { refKind: 'waiting', refId: 'wait-2' },
      { refKind: 'waiting-reply', refId: 'wait-old' }
    ]
    recordJournal(
      core,
      asks.map(({ refKind, refId }) => ({
        workspace: 'work',
        kind: 'approve.request',
        project: 'store',
        address: null,
        sessionId: lead,
        personId: null,
        title: refId,
        needs: 'owner:approve',
        replyTo: null,
        refKind,
        refId,
        source: 'test',
        dedupeKey: `test:${refId}`
      }))
    )
    const live = () =>
      headquarters(core, 'work')
        .cards.flatMap((card) => card.decisions)
        .filter((decision) => decision.live)
        .map((decision) => decision.title)
        .sort()
    expect(live()).toEqual([])
    const approval = addInboxItem(core, {
      kind: 'outgoing-approval',
      title: 'Send?',
      refKind: 'draft',
      refId: 'draft-1',
      dedupeKey: 'outgoing-approval:draft-1'
    })
    const reply = addInboxItem(core, {
      kind: 'hq-waiting-reply',
      title: 'Ann answered',
      dedupeKey: 'hq-waiting-reply:wait-1:101'
    })
    const older = addInboxItem(core, {
      kind: 'hq-waiting-reply',
      title: 'Ann answered before',
      dedupeKey: 'hq-waiting-reply:wait-old:100'
    })
    expect(live()).toEqual(['draft-1', 'wait-1', 'wait-old'])
    markInboxDone(core, approval.record.id)
    markInboxDone(core, older.record.id)
    expect(live()).toEqual(['wait-1'])
    markInboxDone(core, reply.record.id)
    expect(live()).toEqual([])
  } finally {
    core.close()
  }
})

it('an answer a chat asked for needs the owner while its bell card is open, chat closed', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, 'work')
    const q = addWaiting(core, {
      direction: 'on-them',
      title: 'Check?',
      source: 'agent',
      agentSessionId: lead
    })
    recordWaitingReply(core, q.id, { ts: '101', text: 'yes', author: 'Ann', keepUnread: true })
    const reply = addInboxItem(core, {
      kind: 'hq-waiting-reply',
      title: 'Ann answered',
      dedupeKey: `hq-waiting-reply:${q.id}:101`
    })
    const need = () => ownerNeed(readHeadquarters(headquarters(core, 'work'))!.cards[0])
    expect(need()).toBe('now')
    markInboxDone(core, reply.record.id)
    expect(need()).toBe('later')
  } finally {
    core.close()
  }
})

it("a background job's open question needs the owner; a wait with no chat stays a reminder", () => {
  const core = new PulseCore(':memory:')
  try {
    recordJournal(
      core,
      ['job', 'waiting', 'session'].map((refKind) => ({
        workspace: 'work',
        kind: 'job.report',
        project: 'store',
        address: null,
        sessionId: null,
        personId: null,
        title: `asked by ${refKind}`,
        needs: 'owner:decide',
        status: 'open',
        replyTo: null,
        refKind,
        refId: `${refKind}-1`,
        source: 'test',
        dedupeKey: `test:${refKind}`
      }))
    )
    const status = Object.fromEntries(
      headquarters(core, 'work').cards.map((card) => [card.decisions[0]?.title, workStatus(card)])
    )
    expect(status).toEqual({
      'asked by job': 'Needs you',
      'asked by waiting': 'Reminder',
      'asked by session': 'Reminder'
    })
  } finally {
    core.close()
  }
})

/** `asked`: the asker's room at the time of the question; `now`: its room when the answer came. */
function answeredQuestion(core: PulseCore, asked: string, now: string) {
  seed(core, 'asker', asked)
  const q = addWaiting(core, {
    direction: 'on-them',
    title: 'Which hours?',
    source: 'agent',
    agentSessionId: 'asker'
  })
  core.db.prepare("UPDATE sessions SET workspace=? WHERE session_id='asker'").run(now)
  recordWaitingReply(core, q.id, { ts: '4.1', text: 'Sun–Thu', author: 'Ann' })
  return q.id
}

it('an answer reaches the chat that asked even when its room was not known at the time of the question', async () => {
  const core = new PulseCore(':memory:')
  try {
    const id = answeredQuestion(core, '_unassigned', '_all')
    const sent: (string | null)[] = []
    const result = await passHqWaitingReply(
      {
        listOpen: () => listWaitings(core, { status: 'open' }),
        answerTarget: (question, ts) => answerTarget(core, question, ts, true),
        deliver: async (waiting) => {
          sent.push(waiting.agentSessionId)
          return true
        },
        markDelivered: (question, ts) => void markWaitingReplyDelivered(core, question, ts)
      },
      id
    )
    expect(result).toEqual({ ok: true, deliveredTo: 'asker' })
    expect(sent).toEqual(['asker'])
  } finally {
    core.close()
  }
})

it('an answer edited after it was recorded is not offered to another chat', async () => {
  const core = new PulseCore(':memory:')
  try {
    const id = answeredQuestion(core, '_all', '_all')
    core.db.prepare("UPDATE hq_answers SET digest='newer' WHERE question=?").run(id)
    const deliver = vi.fn(async () => true as const)
    const result = await passHqWaitingReply(
      {
        listOpen: () => listWaitings(core, { status: 'open' }),
        answerTarget: (question, ts) => answerTarget(core, question, ts, true),
        answerEdited: (question, ts) => answerEdited(core, question, ts),
        deliver,
        markDelivered: () => {}
      },
      id
    )
    // A 👾 settles on `gone` as already delivered; `no-chat` hands the message on to the router.
    expect(result).toEqual({ ok: false, reason: 'no-chat', edited: true })
    expect(deliver).not.toHaveBeenCalled()
  } finally {
    core.close()
  }
})

it.each([
  ['two real rooms', 'work', 'personal', ''],
  ['a known room later lost', 'work', '_unassigned', ''],
  [
    'a handoff before the room was known',
    '_unassigned',
    '_all',
    "INSERT INTO sessions (session_id,workspace,state,opened_at,last_activity_at,parent_session_id) VALUES ('next','_all','working',1,1,'asker')"
  ],
  ['two possible works', '_unassigned', '_all', 'UPDATE hq_questions SET ambiguous=1'],
  [
    'a work that is gone',
    '_unassigned',
    '_all',
    "INSERT INTO hq_work VALUES ('chat:asker','gone',NULL,'asker','_all','{}',1)"
  ]
])('still refuses an answer after %s', (_name, asked, now, change) => {
  const core = new PulseCore(':memory:')
  try {
    const id = answeredQuestion(core, asked, now)
    core.db.exec(change)
    expect(answerTarget(core, id, '4.1', true)).toBeNull()
  } finally {
    core.close()
  }
})

it('follows a handoff between chats no room has claimed', () => {
  const core = new PulseCore(':memory:')
  try {
    const id = answeredQuestion(core, '_unassigned', '_unassigned')
    seed(core, 'next', '_unassigned', 'asker')
    expect(answerTarget(core, id, '4.1')?.sessionId).toBe('next')
  } finally {
    core.close()
  }
})

function askFrom(core: PulseCore, session: string, title: string) {
  return addWaiting(core, {
    direction: 'on-them',
    title,
    project: 'store',
    source: 'agent',
    agentSessionId: session
  }).id
}
function place(core: PulseCore, session: string, room: string) {
  core.db.prepare('UPDATE sessions SET workspace=? WHERE session_id=?').run(room, session)
}

it('a question asked before its chat had a room shows on the card of its work', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, '_unassigned')
    const beforePlan = askFrom(core, lead, 'Before the plan?')
    syncWorks(core, [plan('release')])
    const afterPlan = askFrom(core, lead, 'After the plan?')
    place(core, lead, 'work')
    syncWorks(core, [plan('release')])
    for (const room of ['work', null]) {
      const cards = headquarters(core, room).cards
      expect(cards.map((card) => card.plan)).toEqual(['release'])
      expect(cards[0].review).toBe(false)
      expect(cards[0].questions.map((q) => q.id).sort()).toEqual([beforePlan, afterPlan].sort())
    }
    expect(headquarters(core, 'personal').cards).toEqual([])
    expect(headquarters(core, '_unassigned').cards).toEqual([])
  } finally {
    core.close()
  }
})

it('an open question stays on the Board of all rooms while its work is still in another room', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, lead, '_unassigned')
    syncWorks(core, [plan('release')])
    const late = askFrom(core, lead, 'Asked before the room?')
    place(core, lead, 'work')
    const early = askFrom(core, lead, 'Asked in work?')
    place(core, lead, 'personal')
    const cards = headquarters(core, null).cards
    const shown = cards.flatMap((card) => card.questions.map((q) => [q.id, card.room]))
    expect(shown.sort()).toEqual(
      [
        [late, 'personal'],
        [early, 'work']
      ].sort()
    )
    expect(cards.find((card) => card.plan)?.questions).toEqual([])
  } finally {
    core.close()
  }
})

it('a question keeps the room it was asked in unless that room was not known yet', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, 'moved', 'work')
    seed(core, 'homeless', '_unassigned')
    const moved = askFrom(core, 'moved', 'Asked in work?')
    const homeless = askFrom(core, 'homeless', 'Asked nowhere?')
    place(core, 'moved', 'personal')
    const shown = (room: string) =>
      headquarters(core, room).cards.flatMap((card) => card.questions.map((q) => q.id))
    expect(shown('work')).toEqual([moved])
    expect(shown('personal')).toEqual([])
    expect(shown('_unassigned')).toEqual([homeless])
  } finally {
    core.close()
  }
})

it('the router counts a question asked before its chat had a room, only in the room the chat got', () => {
  const core = new PulseCore(':memory:')
  try {
    seed(core, 'placed', '_unassigned')
    seed(core, 'homeless', '_unassigned')
    seed(core, 'moved', 'personal')
    askFrom(core, 'placed', 'DEV-321 placed?')
    askFrom(core, 'homeless', 'DEV-322 homeless?')
    askFrom(core, 'moved', 'DEV-323 moved?')
    place(core, 'placed', 'work')
    place(core, 'moved', 'work')
    const router = pulseRouter(() => core)
    const seen = (room: string) => {
      const scope = { room, projects: ['store'] }
      return [
        router.roomTaskWaitings(scope).map((w) => w.title),
        router.roomWaitings(scope, null, Number.MAX_SAFE_INTEGER).map((w) => w.tasks[0])
      ]
    }
    expect(seen('work')).toEqual([['DEV-321 placed?'], ['DEV-321']])
    expect(seen('personal')).toEqual([[], []])
  } finally {
    core.close()
  }
})
