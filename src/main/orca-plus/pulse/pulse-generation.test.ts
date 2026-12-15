import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PulseCore } from './pulse-core'
import { pulseDbPath } from './pulse-db'
import { addInboxItem } from './pulse-inbox'

const directories: string[] = []
const open: PulseCore[] = []

async function twoConnections(): Promise<[PulseCore, PulseCore]> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-pulse-gen-'))
  directories.push(directory)
  const path = pulseDbPath(directory)
  const first = new PulseCore(path)
  const second = new PulseCore(path)
  open.push(first, second)
  return [first, second]
}

afterEach(async () => {
  for (const core of open.splice(0)) {
    core.close()
  }
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('PulseCore.generation', () => {
  it('holds while nothing is written', async () => {
    const [core] = await twoConnections()
    expect(core.generation('inbox')).toBe(core.generation('inbox'))
    expect(core.generation('journal')).toBe(core.generation('journal'))
  })

  it('moves on a write through this connection, for that table only', async () => {
    const [core] = await twoConnections()
    const inbox = core.generation('inbox')
    const journal = core.generation('journal')
    addInboxItem(core, { kind: 'test', title: 'one' })
    expect(core.generation('inbox')).not.toBe(inbox)
    expect(core.generation('journal')).toBe(journal)
  })

  it('moves on a write by a second connection on the same file', async () => {
    const [core, other] = await twoConnections()
    const inbox = core.generation('inbox')
    const journal = core.generation('journal')
    addInboxItem(other, { kind: 'test', title: 'from the other connection' })
    expect(core.generation('inbox')).not.toBe(inbox)
    // Why: another connection's commit is seen through data_version, which is not per table.
    expect(core.generation('journal')).not.toBe(journal)
  })

  it('moves on a raw DELETE that skips the record modules', async () => {
    const [core] = await twoConnections()
    addInboxItem(core, { kind: 'test', title: 'one' })
    const before = core.generation('inbox')
    core.db.exec('DELETE FROM inbox')
    expect(core.generation('inbox')).not.toBe(before)
    const journal = core.generation('journal')
    core.db.exec('DELETE FROM journal')
    // Why: a DELETE matching no rows fires no row trigger, so the generation may hold.
    expect(core.generation('journal')).toBe(journal)
  })

  it('moves for a kind only when a row of that kind is written, moved in or moved out', async () => {
    const [core] = await twoConnections()
    const quiet = ['hq-intake', 'slack-request']
    const before = core.generation('inbox', quiet)
    const { record } = addInboxItem(core, { kind: 'agent-finished', title: 'noise' })
    expect(core.generation('inbox', quiet)).toBe(before)
    expect(core.generation('inbox')).not.toBe(core.generation('journal'))
    addInboxItem(core, { kind: 'slack-request', title: 'ask' })
    const afterAdd = core.generation('inbox', quiet)
    expect(afterAdd).not.toBe(before)
    core.db.prepare("UPDATE inbox SET title = 'x' WHERE id = ?").run(record.id)
    expect(core.generation('inbox', quiet)).toBe(afterAdd)
    core.db.prepare("UPDATE inbox SET kind = 'hq-intake' WHERE id = ?").run(record.id)
    const afterMoveIn = core.generation('inbox', quiet)
    expect(afterMoveIn).not.toBe(afterAdd)
    core.db.prepare("UPDATE inbox SET kind = 'agent-finished' WHERE id = ?").run(record.id)
    expect(core.generation('inbox', quiet)).not.toBe(afterMoveIn)
    const afterMoveOut = core.generation('inbox', quiet)
    core.db.exec("DELETE FROM inbox WHERE kind = 'slack-request'")
    expect(core.generation('inbox', quiet)).not.toBe(afterMoveOut)
  })

  it('moves for every kind on a write by a second connection', async () => {
    const [core, other] = await twoConnections()
    const before = core.generation('inbox', ['hq-intake'])
    addInboxItem(other, { kind: 'agent-finished', title: 'from the other connection' })
    expect(core.generation('inbox', ['hq-intake'])).not.toBe(before)
  })

  it('stays correct when more distinct kinds are written than it keeps', async () => {
    const [core] = await twoConnections()
    const before = core.generation('inbox', ['hq-intake'])
    for (let n = 0; n < 300; n += 1) {
      addInboxItem(core, { kind: `kind-${n}`, title: `t${n}` })
    }
    const flooded = core.generation('inbox', ['hq-intake'])
    expect(flooded).not.toBe(before)
    addInboxItem(core, { kind: 'hq-intake', title: 'ask' })
    expect(core.generation('inbox', ['hq-intake'])).not.toBe(flooded)
  })
})
