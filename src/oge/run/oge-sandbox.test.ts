import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { expect, test } from 'vitest'
import { createPulseFixture } from './pulse-fixture'

const ROOT = resolve(import.meta.dirname, '../../..')
const PROBE = `
import { dropForeignEnv } from './src/oge/run/oge-config'
import { openPulse } from './src/oge/read-orca/pulse-source'
import { OgeStore } from './src/oge/store/oge-store'
dropForeignEnv()
const pulse = openPulse(process.env.OGE_PULSE_DB)
const sorted = (db, sql) => { try { return db.prepare(sql).all().length } catch (error) { return error.message } }
const live = sorted(pulse, 'SELECT ts FROM conversation_messages ORDER BY text || ts')
const store = new OgeStore(process.env.OGE_HOME + '/oge.db')
store.db.exec('CREATE TABLE big (body TEXT)')
store.db.exec(\`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
  INSERT INTO big SELECT hex(randomblob(400)) FROM n\`)
const own = sorted(store.db, 'SELECT rowid FROM big ORDER BY body || rowid')
let write = 'allowed'
try { require('node:fs').closeSync(require('node:fs').openSync(process.env.OGE_PULSE_DB, 'r+')) } catch (error) { write = error.code }
console.log(JSON.stringify({ live, own, write }))
`

test.runIf(process.platform === 'darwin')(
  'a sort too big for memory works in the sandbox, a write to the live base does not',
  async () => {
    // Why realpath: the sandbox compares real paths, and macOS temp folders sit behind a symlink.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oge-')))
    try {
      const home = join(dir, 'home')
      const pulseDb = join(dir, 'pulse.db')
      mkdirSync(join(home, 'tmp'), { recursive: true })
      const live = createPulseFixture(pulseDb, 0)
      live.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20000)
        INSERT INTO conversation_messages (conversation_id, ts, text) SELECT 'c1', i, hex(randomblob(400)) FROM n`)
      live.close()
      const probe = join(dir, 'probe.cjs')
      await build({
        stdin: { contents: PROBE, resolveDir: ROOT, loader: 'ts' },
        outfile: probe,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        logLevel: 'error'
      })
      const out = execFileSync(
        '/usr/bin/sandbox-exec',
        [
          '-D',
          `OGE=${home}`,
          '-D',
          `PULSE_SHM=${pulseDb}-shm`,
          '-f',
          join(ROOT, 'scripts/oge/oge.sb'),
          process.execPath,
          probe
        ],
        {
          encoding: 'utf8',
          env: { OGE_HOME: home, OGE_PULSE_DB: pulseDb, SQLITE_TMPDIR: join(home, 'tmp') }
        }
      )
      expect(JSON.parse(out)).toEqual({ live: 20_000, own: 20_000, write: 'EPERM' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
  30_000
)
