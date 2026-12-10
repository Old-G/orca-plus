import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ensureHqPersonAliases,
  refreshHqPersonAliases,
  resetHqPersonAliasesForTest,
  setHqAliasesSource
} from '../hq-today/hq-people-aliases'
import { PulseDb } from '../orca-plus/pulse/pulse-db'
import { RuntimePulseCommands } from './runtime-pulse-commands'

let dir: string
let db: PulseDb
let commands: RuntimePulseCommands

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hq-aliases-'))
  db = new PulseDb(':memory:')
  commands = new RuntimePulseCommands(() => db)
})

afterEach(async () => {
  resetHqPersonAliasesForTest()
  db.close()
  await rm(dir, { recursive: true, force: true })
})

async function pageFor(personId: string, aliases: string[]): Promise<void> {
  await mkdir(join(dir, 'people'), { recursive: true })
  await writeFile(
    join(dir, 'people', 'zed.md'),
    `---\npulse_person_id: ${personId}\naliases:\n${aliases.map((a) => `  - ${a}`).join('\n')}\n---\n# Zed\n`
  )
  setHqAliasesSource(() => dir)
  await refreshHqPersonAliases()
}

describe('pulse people and HQ aliases', () => {
  it('adds the aliases from the person page to the list and the snapshot, not to the database', async () => {
    const zed = commands.pulseUpsertPerson({ name: 'Zed Park' })
    await pageFor(zed.id, ['Zed Parker'])
    expect(commands.pulseListPeople()[0].aliases).toEqual(['Zed Parker'])
    expect(commands.pulseSnapshot().people[0].aliases).toEqual(['Zed Parker'])
    expect(db.listPeople()[0].aliases).toBeUndefined()
  })

  it('does not create a second person for a name that is an alias, or rename the first', async () => {
    const zed = commands.pulseUpsertPerson({ name: 'Zed Park' })
    await pageFor(zed.id, ['Zed Parker'])
    const again = commands.pulseUpsertPerson({ name: 'zed parker' })
    expect(again.id).toBe(zed.id)
    expect(commands.pulseListPeople()).toHaveLength(1)
    expect(commands.pulseListPeople()[0].name).toBe('Zed Park')
  })

  it('still creates a person for a new name', async () => {
    const zed = commands.pulseUpsertPerson({ name: 'Zed Park' })
    await pageFor(zed.id, ['Zed Parker'])
    const bob = commands.pulseUpsertPerson({ name: 'Bob Stone' })
    expect(bob.id).not.toBe(zed.id)
    expect(commands.pulseListPeople()).toHaveLength(2)
  })

  it('works without an HQ folder', () => {
    const zed = commands.pulseUpsertPerson({ name: 'Zed Park' })
    expect(commands.pulseListPeople()[0].aliases).toBeUndefined()
    expect(commands.pulseUpsertPerson({ name: 'Zed Park' }).id).toBe(zed.id)
  })

  it('finds the alias on a cold cache once the first read is awaited', async () => {
    const zed = commands.pulseUpsertPerson({ name: 'Zed Park' })
    await mkdir(join(dir, 'people'), { recursive: true })
    await writeFile(
      join(dir, 'people', 'zed.md'),
      `---\npulse_person_id: ${zed.id}\naliases:\n  - Zed Parker\n---\n# Zed\n`
    )
    setHqAliasesSource(() => dir)
    // the cache is cold: a request awaits the first read, as the RPC methods do
    await ensureHqPersonAliases()
    expect(commands.pulseUpsertPerson({ name: 'Zed Parker' }).id).toBe(zed.id)
    expect(commands.pulseListPeople()).toHaveLength(1)
  })

  it('drops the aliases when the HQ folder changes', async () => {
    const zed = commands.pulseUpsertPerson({ name: 'Zed Park' })
    await pageFor(zed.id, ['Zed Parker'])
    expect(commands.pulseListPeople()[0].aliases).toEqual(['Zed Parker'])
    const other = await mkdtemp(join(tmpdir(), 'hq-aliases-other-'))
    try {
      let current = dir
      setHqAliasesSource(() => current)
      await ensureHqPersonAliases()
      expect(commands.pulseListPeople()[0].aliases).toEqual(['Zed Parker'])
      current = other
      await ensureHqPersonAliases()
      expect(commands.pulseListPeople()[0].aliases).toBeUndefined()
      expect(commands.pulseUpsertPerson({ name: 'Zed Parker' }).id).not.toBe(zed.id)
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })
})
