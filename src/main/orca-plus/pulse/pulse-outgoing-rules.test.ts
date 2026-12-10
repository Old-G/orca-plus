import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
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
})
