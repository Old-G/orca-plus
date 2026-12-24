import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OgePart } from '../kernel/part'
import { OGE_PARTS } from '../parts'
import { OgeStore } from '../store/oge-store'
import { dropForeignEnv, readOgeConfig, type OgeConfig } from './oge-config'
import { PASS_EVERY_MS, runLoop, type OgeHealth } from './oge-loop'
import { verifyCore } from './verify-core'

declare const __OGE_VERSION__: string

const COMMANDS = Object.assign({}, ...OGE_PARTS.map((part) => part.commands ?? {})) as NonNullable<
  OgePart['commands']
>
const USAGE = `oge ${['run', 'health', 'verify <row>', 'stop', ...Object.keys(COMMANDS)].join(' | ')}`

function openStore(config: OgeConfig): OgeStore {
  const path = join(config.home, 'oge.db')
  if (!existsSync(path)) {
    throw new Error(`oge: no base at ${path}, OGE has not run yet`)
  }
  return new OgeStore(path, OGE_PARTS)
}

function health(config: OgeConfig): number {
  const store = openStore(config)
  try {
    const state = store.as('cli').state<OgeHealth>('health')
    const ageMs = state?.goodAt ? Date.now() - state.goodAt : Infinity
    // Why ten: a busy base or a loaded Mac may spoil a few looks in a row.
    const ok = state !== null && !state.stopped && ageMs < PASS_EVERY_MS * 10
    console.log(
      JSON.stringify(
        { ok, goodSecAgo: Number.isFinite(ageMs) ? Math.round(ageMs / 1000) : null, ...state },
        null,
        2
      )
    )
    return ok ? 0 : 1
  } finally {
    store.close()
  }
}

async function verify(config: OgeConfig, row: string, args: readonly string[]): Promise<number> {
  const check = row === 'g1' ? verifyCore : OGE_PARTS.find((part) => part.row === row)?.verify
  if (!check) {
    console.error(`oge: nothing to verify for ${row}`)
    return 1
  }
  const store = openStore(config)
  try {
    const lines = await check({ ...config, tx: store.as(`verify:${row}`), args })
    console.log(lines.join('\n'))
    return 0
  } finally {
    store.close()
  }
}

async function main([command, ...args]: readonly string[]): Promise<number> {
  dropForeignEnv()
  const config = readOgeConfig()
  switch (command) {
    case 'run': {
      const why = await runLoop(config, OGE_PARTS, __OGE_VERSION__, {
        pageRows: Number(process.env.OGE_PAGE_ROWS) || undefined
      })
      console.log(`${new Date().toISOString()} oge stopped: ${why}`)
      return 0
    }
    case 'health':
      return health(config)
    case 'verify':
      return verify(config, args[0]?.toLowerCase() ?? '', args.slice(1))
    case 'stop':
      writeFileSync(join(config.home, 'STOP'), `${new Date().toISOString()} oge stop\n`)
      console.log('STOP written; OGE leaves before its next look')
      return 0
    default:
      if (command && Object.hasOwn(COMMANDS, command)) {
        return COMMANDS[command]!(config, args)
      }
      console.error(USAGE)
      return 2
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
)
