import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { runPass } from '../../run/oge-pass'
import { OgeStore } from '../../store/oge-store'
import { worksPart } from '../works/part'
import { WorksFixture } from '../works/works-fixture'
import { ownerWaits } from './owner-waits'
import { proofPart } from './part'

const parts = [worksPart, proofPart]

test('one list of what waits for the owner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oge-waits-'))
  const store = new OgeStore(':memory:', parts)
  const live = new WorksFixture(join(dir, 'pulse.db'))
  const at = live.start
  try {
    mkdirSync(join(dir, 'runs'))
    live.db.exec(
      'ALTER TABLE journal ADD COLUMN title TEXT; ALTER TABLE journal ADD COLUMN needs TEXT; ALTER TABLE journal ADD COLUMN status TEXT'
    )
    const look = async (): Promise<string[]> => {
      const result = await runPass({
        store,
        pulseDb: join(dir, 'pulse.db'),
        runsDir: join(dir, 'runs'),
        parts
      })
      expect(result.errors).toEqual({})
      return ownerWaits(store.as('test')).map((wait) => wait.source)
    }
    live.plan('W1', 'one', 'a')
    live.chat('a', { role: 'lead' })
    live.chat('b')
    // The owner is whoever our messages leave as; Orca+ also keeps the bare first name.
    live.db.exec(`INSERT INTO people (id, name, slack_user_id) VALUES ('p2', 'Bob Acme', 'U2');
      INSERT INTO people (id, name) VALUES ('p3', 'Bob')`)
    live.sent('2.1', '2.1', 'a', at)
    live.db.exec("UPDATE conversation_messages SET author_id = 'U2' WHERE direction = 'out'")

    const card = live.db.prepare(
      `INSERT INTO drafts (id, kind, status, target, body, created_at, updated_at, payload)
       VALUES (?, 'message', ?, 'Ann', ?, ?, ?, ?)`
    )
    const payload = JSON.stringify({ service: 'Slack', agentSessionId: 'a' })
    card.run('card1', 'pending', 'About DEV-1: first', at, at, payload)
    card.run('card2', 'pending', 'About DEV-1: second', at + 1, at + 1, payload)
    card.run('gone', 'sent', 'About DEV-2', at, at, payload)

    const ask = live.db.prepare(
      'INSERT INTO journal (id, at, kind, session_id, title, needs, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    ask.run('q1', at, 'chat.report', 'b', 'Check 2 held messages for Ann', 'owner:decide', 'open')
    ask.run(
      'q2',
      at + 1,
      'chat.report',
      'b',
      'Check 3 held messages for Ann',
      'owner:decide',
      'open'
    )
    ask.run('q3', at + 2, 'chat.report', 'a', 'Roll back DEV-1?', 'owner:reply', 'open')
    ask.run('echo', at, 'approve.request', 'a', 'A card', 'owner:approve', 'open')
    ask.run('news', at, 'chat.report', 'a', 'Done', 'none', 'open')
    ask.run('old', at, 'chat.report', 'a', 'Answered', 'owner:decide', 'done')

    const wait = live.db.prepare(
      `INSERT INTO waitings (id, direction, person_id, agent_session_id, title, source, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'chat', ?, ?)`
    )
    wait.run('w1', 'on-me', 'p1', null, 'Pay the bill', 'open', at)
    wait.run('w2', 'on-them', 'p3', null, 'Bob signs in', 'open', at + 1)
    wait.run('w3', 'on-them', 'p1', null, 'Ann answers', 'open', at)
    wait.run('w5', 'on-me', 'p1', 'a', 'Pay invoice 123', 'open', at + 2)
    wait.run('w6', 'on-me', 'p1', 'a', 'Pay invoice 124', 'open', at + 3)
    wait.run('w7', 'on-me', 'p1', 'a', 'Roll back  DEV-1?', 'open', at + 4)
    wait.run('w4', 'on-me', 'p1', null, 'Paid', 'done', at)

    expect(await look()).toEqual([
      'drafts/card1',
      'drafts/card2',
      'journal/q1',
      'journal/q3',
      'waitings/w1',
      'waitings/w2',
      'waitings/w5',
      'waitings/w6'
    ])
    const [first, , held, rollback] = ownerWaits(store.as('test'))
    expect(first).toMatchObject({ kind: 'card', work: 'W1', also: [] })
    expect(held).toMatchObject({ also: ['journal/q2'] })
    expect(rollback).toMatchObject({ also: ['waitings/w7'] })

    // An answer takes the question off at the next pass, though its time stays old.
    live.db.exec("UPDATE journal SET status = 'done' WHERE id IN ('q1', 'q2')")
    expect(await look()).not.toContain('journal/q1')
  } finally {
    live.db.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
