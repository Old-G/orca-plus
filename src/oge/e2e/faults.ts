import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { OgeTx } from '../store/oge-tx'
import type { FakeWorld } from './fake-world'

/** `busy`: another program holds oge.db. The others stop OGE at this very write; nothing it does after counts.
 *  Not a real SIGKILL, that one is in `run/oge-kill.test.ts`: here every single write gets its turn. */
export type Fault = 'busy' | 'killed before commit' | 'killed after commit'

type Write = (tx: OgeTx) => unknown

/** Runs `work` and names the writes, by their turn, that changed more than a cursor. */
export async function writesOf(world: FakeWorld, work: () => Promise<void>): Promise<number[]> {
  const { store } = world
  const real = store.transaction.bind(store)
  const changes = (): number => Number(store.db.prepare('SELECT total_changes() AS n').get()!.n)
  const found: number[] = []
  let turn = 0
  store.transaction = ((actor: string, write: Write) => {
    const before = changes()
    const result = real(actor, write)
    if (changes() - before > (actor === 'reader' ? 1 : 0)) {
      found.push(turn)
    }
    turn++
    return result
  }) as typeof store.transaction
  await work()
  store.transaction = real
  return found
}

/** The write number `at` of this OGE process fails so. Returns whether its turn has come. */
export function failWrite(world: FakeWorld, at: number, fault: Fault): () => boolean {
  const { store } = world
  const real = store.transaction.bind(store)
  let turn = 0
  store.transaction = ((actor: string, write: Write) => {
    if (turn++ !== at) {
      return real(actor, write)
    }
    if (fault === 'busy') {
      store.db.exec('PRAGMA busy_timeout = 1')
      const other = new DatabaseSync(join(world.dir, 'oge.db'))
      other.exec('BEGIN IMMEDIATE')
      try {
        return real(actor, write)
      } finally {
        other.close()
      }
    }
    real(actor, (tx) => {
      const result = write(tx)
      if (fault === 'killed before commit') {
        store.db.close()
      }
      return result
    })
    store.db.close()
    throw new Error('killed')
  }) as typeof store.transaction
  return () => turn > at
}

/** Another process holds Orca+'s base for `ms`. A timer here would not do: OGE reads synchronously. */
export async function holdOrcaBase(
  world: FakeWorld,
  ms: number
): Promise<{ freed: Promise<void> }> {
  const script = `const db = new (require('node:sqlite').DatabaseSync)(process.argv[1])
db.exec('BEGIN EXCLUSIVE'); console.log('held'); setTimeout(() => db.close(), ${ms})`
  const child = spawn(process.execPath, ['-e', script, world.pulseDb])
  const freed = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  await new Promise((resolve) => child.stdout.once('data', resolve))
  return { freed }
}
