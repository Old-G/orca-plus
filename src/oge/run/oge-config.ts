import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type OgeConfig = {
  home: string
  pulseDb: string
  runsDir: string
  frozenDir?: string
  port?: number
}

export function ogeHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.OGE_HOME ?? join(homedir(), 'Library', 'Application Support', 'og-plus')
}

/** `config.json` in OGE's folder (written by the installer); an `OGE_*` variable wins, for trials. */
export function readOgeConfig(env: NodeJS.ProcessEnv = process.env): OgeConfig {
  const home = ogeHome(env)
  const file = join(home, 'config.json')
  const saved = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Partial<OgeConfig>)
    : {}
  const pulseDb = env.OGE_PULSE_DB ?? saved.pulseDb
  const runsDir = env.OGE_RUNS_DIR ?? saved.runsDir
  if (!pulseDb || !runsDir) {
    throw new Error(`oge: set pulseDb and runsDir in ${file}`)
  }
  // Closed unless the owner wrote a port into the file: no default and no variable opens it.
  const port = Number(saved.port) || undefined
  return { home, pulseDb, runsDir, frozenDir: env.OGE_FROZEN_DIR ?? saved.frozenDir, port }
}

// Why a list of what stays: OGE must have nothing to act with, whatever launchd hands down.
// SQLITE_TMPDIR: big sorts need a temp file, and the sandbox allows one only in OGE's folder.
const KEPT_ENV = /^(?:PATH|HOME|TMPDIR|LANG|LC_\w+|USER|SQLITE_TMPDIR|OGE_\w+)$/

export function dropForeignEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of Object.keys(env)) {
    if (!KEPT_ENV.test(name)) {
      delete env[name]
    }
  }
}
