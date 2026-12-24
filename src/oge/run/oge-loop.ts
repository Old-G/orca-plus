import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OgePart } from '../kernel/part'
import { OgeStore } from '../store/oge-store'
import type { OgeConfig } from './oge-config'
import { readUsage, stopReason, type OgeUsage } from './oge-limits'
import { runPass, type OgePassResult } from './oge-pass'

export const PASS_EVERY_MS = 12_000

export type OgeHealth = {
  version: string
  pid: number
  startedAt: number
  /** The last look that read everything; null until there is one. */
  goodAt: number | null
  passMs: number
  passes: number
  cpuPct: number
  /** The peak the system saw, a pass included. */
  maxRssMb: number
  usage: OgeUsage
  last: OgePassResult
  stopped: string | null
}

/** Looks every 12 s until something says stop; returns why it stopped. */
export async function runLoop(
  config: OgeConfig,
  parts: readonly OgePart[],
  version: string,
  options: { usage?: () => Promise<OgeUsage>; everyMs?: number; pageRows?: number } = {}
): Promise<string> {
  mkdirSync(config.home, { recursive: true, mode: 0o700 })
  const store = new OgeStore(join(config.home, 'oge.db'), parts)
  const startedAt = Date.now()
  let passes = 0
  let signal: string | null = null
  let wake = (): void => {}
  const onSignal = (name: NodeJS.Signals): void => {
    signal = name
    wake()
  }
  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)
  let last: OgePassResult = { rows: 0, plans: 0, events: 0, errors: {}, complete: false }
  let passMs = 0
  let goodAt: number | null = null
  const stops: (() => void)[] = []
  try {
    for (const part of parts) {
      try {
        stops.push(part.start?.(config) ?? (() => {}))
      } catch (error) {
        console.error(`oge ${part.name}: ${error instanceof Error ? error.message : error}`)
      }
    }
    for (;;) {
      const usage = await (options.usage ?? readUsage)()
      const stopped = signal ?? stopReason(config.home, usage)
      const cpu = process.cpuUsage()
      const health: OgeHealth = {
        version,
        pid: process.pid,
        startedAt,
        goodAt,
        passMs,
        passes,
        cpuPct:
          Math.round(((cpu.user + cpu.system) / 10 / Math.max(1, Date.now() - startedAt)) * 100) /
          100,
        maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
        usage,
        last,
        stopped
      }
      store.transaction('oge', (tx) => tx.setState('health', health))
      if (stopped) {
        writeFileSync(join(config.home, 'stopped.txt'), `${new Date().toISOString()} ${stopped}\n`)
        return stopped
      }
      const from = performance.now()
      last = await runPass({ ...config, store, parts, pageRows: options.pageRows })
      passMs = Math.round(performance.now() - from)
      passes++
      goodAt = last.complete ? Date.now() : goodAt
      if (!signal) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, options.everyMs ?? PASS_EVERY_MS)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
    }
  } finally {
    stops.forEach((stop) => stop())
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
    store.close()
  }
}
