import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { OgePart, OgeService } from '../kernel/part'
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
  /** How many looks in a row each source or part has failed. */
  failing: Record<string, number>
  /** Services that do not work now, by part, and why. The looks go on without them, so `ok` stays. */
  down: Record<string, string>
  /** Services that are switched off, by part; no error. */
  off: Record<string, string>
  stopped: string | null
}

// Why ten: a busy base or a loaded Mac may spoil a few looks in a row.
const STALE_MS = PASS_EVERY_MS * 10
const FAILING_LOOKS = 5

/** `reading`: the live base and the plans come in. `ok`: that, and nothing keeps failing. */
export function judgeHealth(state: OgeHealth | null, now: number) {
  const ageMs = state?.goodAt ? now - state.goodAt : Infinity
  const reading = state !== null && !state.stopped && ageMs < STALE_MS
  const broken = Object.entries(state?.failing ?? {})
    .filter(([, looks]) => looks >= FAILING_LOOKS)
    .map(([name]) => `${name}: ${state?.last.errors[name]}`)
  return {
    ok: reading && broken.length === 0,
    reading,
    broken,
    goodSecAgo: Number.isFinite(ageMs) ? Math.round(ageMs / 1000) : null
  }
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function startServices(
  config: OgeConfig,
  parts: readonly OgePart[]
): { services: Map<string, OgeService>; off: Record<string, string> } {
  const off: Record<string, string> = {}
  const services = new Map<string, OgeService>()
  for (const part of parts) {
    try {
      const service = part.start?.(config)
      if (service && 'off' in service) {
        off[part.name] = service.off
      } else if (service) {
        services.set(part.name, service)
      }
    } catch (error) {
      const why = reason(error)
      console.error(`oge ${part.name}: ${why}`)
      services.set(part.name, { stop: () => {}, problem: () => why })
    }
  }
  return { services, off }
}

function problemsOf(services: ReadonlyMap<string, OgeService>): Record<string, string> {
  const down: Record<string, string> = {}
  for (const [name, service] of services) {
    const why = service.problem()
    if (why !== null) {
      down[name] = why
    }
  }
  return down
}

function tellServices(services: ReadonlyMap<string, OgeService>, goodAt: number | null): void {
  for (const [name, service] of services) {
    try {
      service.looked?.(goodAt)
    } catch (error) {
      console.error(`oge ${name}: ${reason(error)}`)
    }
  }
}

/** Looks every 12 s until something says stop; returns why it stopped. */
export async function runLoop(
  config: OgeConfig,
  parts: readonly OgePart[],
  version: string,
  options: {
    usage?: () => Promise<OgeUsage>
    everyMs?: number
    pageRows?: number
    onLook?: (health: OgeHealth) => Promise<void>
  } = {}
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
  let failing: Record<string, number> = {}
  const { services, off } = startServices(config, parts)
  try {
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
        failing,
        down: problemsOf(services),
        off,
        stopped
      }
      store.transaction('oge', (tx) => tx.setState('health', health))
      if (stopped) {
        writeFileSync(join(config.home, 'stopped.txt'), `${new Date().toISOString()} ${stopped}\n`)
        return stopped
      }
      await options.onLook?.(health)
      if (signal) {
        continue
      }
      const from = performance.now()
      last = await runPass({ ...config, store, parts, pageRows: options.pageRows })
      passMs = Math.round(performance.now() - from)
      passes++
      failing = Object.fromEntries(
        Object.keys(last.errors).map((name) => [name, (failing[name] ?? 0) + 1])
      )
      goodAt = last.complete ? Date.now() : goodAt
      tellServices(services, goodAt)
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
    for (const [name, service] of services) {
      try {
        service.stop()
      } catch (error) {
        console.error(`oge ${name}: ${reason(error)}`)
      }
    }
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
    store.close()
  }
}
