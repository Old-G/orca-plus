import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { matchStandingRule } from '../../../shared/outgoing-approval/outgoing-standing-rules'
import { PulseDb } from './pulse-db'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('HX T2c: outgoing_rules', () => {
  it('appears in a file already at the current version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-rules-'))
    dirs.push(dir)
    const path = join(dir, 'pulse.db')
    new PulseDb(path).close()
    const raw = new Database(path)
    raw.exec('DROP TABLE outgoing_rules')
    raw.close()
    const db = new PulseDb(path)
    const rule = db.outgoingRules.add({
      service: 'Slack',
      operation: 'send message',
      target: ' D1 ',
      draftId: 'd1'
    })
    expect(db.outgoingRules.listLive(Date.now()).map((r) => [r.id, r.target])).toEqual([
      [rule.id, 'D1']
    ])
    expect(db.outgoingRules.add({ ...rule, draftId: 'd2' }).id).toBe(rule.id)
    expect(db.outgoingRules.remove(rule.id)).toBe(true)
    expect(db.outgoingRules.listLive(Date.now())).toEqual([])
    db.close()
  })

  it('marks a kept rule top-level; a row from before the mark stays and never matches (HX T11c)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-rules-'))
    dirs.push(dir)
    const path = join(dir, 'pulse.db')
    new PulseDb(path).close()
    // The table as the build before T11c left it: no scope column, one live rule from a thread reply.
    const raw = new Database(path)
    raw.exec('DROP TABLE outgoing_rules')
    raw.exec(
      'CREATE TABLE outgoing_rules (id TEXT PRIMARY KEY, service TEXT NOT NULL, operation TEXT NOT NULL, target TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_from_draft TEXT)'
    )
    const now = Date.now()
    raw
      .prepare('INSERT INTO outgoing_rules VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('old', 'Slack', 'send message', 'C1', now - 1000, now + 86_400_000, 'thread-draft')
    raw.close()
    const db = new PulseDb(path)
    const post = {
      service: 'Slack',
      operation: 'send message',
      target: 'C1',
      draftKind: 'message' as const,
      editField: 'message'
    }
    const [old] = db.outgoingRules.listLive(Date.now())
    expect(old).toMatchObject({ id: 'old', scope: null })
    expect(matchStandingRule(post, db.outgoingRules.listLive(Date.now()), Date.now())).toBeNull()

    const fresh = db.outgoingRules.add({ ...post, draftId: 'd2' })
    expect(fresh.id).not.toBe('old')
    expect(fresh.scope).toBe('top-level')
    expect(db.outgoingRules.get('old')).toMatchObject({ scope: null })
    expect(matchStandingRule(post, db.outgoingRules.listLive(Date.now()), Date.now())?.id).toBe(
      fresh.id
    )
    expect(db.outgoingRules.add({ ...post, draftId: 'd3' }).id).toBe(fresh.id)
    db.close()
  })
})
