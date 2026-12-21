// Custom build (T10 pulse-retention): prunes pulse.db a few minutes after start and once a day;
// the one VACUUM after the first prune waits until the owner has been away for 10 minutes.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { PulseDb } from './pulse-db'

const FIRST_AFTER_MS = 3 * 60_000
const EVERY_MS = 24 * 60 * 60_000
const IDLE_CHECK_MS = 5 * 60_000
const VACUUM_IDLE_S = 10 * 60
const STEP_PAUSE_MS = 25

export function startPulseRetention(deps: {
  retention: () => PulseDb['retention']
  userData: string
  idleSeconds: () => number
}): () => void {
  let running = false
  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, STEP_PAUSE_MS))
  const backupPath = () => {
    const dir = join(deps.userData, 'backups')
    mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
    return join(dir, `orca-plus-pulse-pre-prune-${stamp}.db`)
  }
  const prune = async () => {
    if (running) {
      return
    }
    running = true
    try {
      const gone = await deps.retention().prune({ now: Date.now(), backupPath, pause })
      console.log('[pulse-retention] pruned', gone)
    } catch (error) {
      console.warn('[pulse-retention] prune failed, nothing more deleted', error)
    } finally {
      running = false
    }
  }
  const vacuumWhenAway = () => {
    if (running || deps.idleSeconds() < VACUUM_IDLE_S) {
      return
    }
    try {
      if (deps.retention().vacuumOwed()) {
        const started = Date.now()
        deps.retention().vacuum(Date.now())
        console.log(`[pulse-retention] vacuumed in ${Date.now() - started} ms`)
      }
    } catch (error) {
      console.warn('[pulse-retention] vacuum failed', error)
    }
  }
  const timers = [
    setTimeout(() => void prune(), FIRST_AFTER_MS),
    setInterval(() => void prune(), EVERY_MS),
    setInterval(vacuumWhenAway, IDLE_CHECK_MS)
  ]
  for (const timer of timers) {
    timer.unref?.()
  }
  return () => {
    for (const timer of timers) {
      clearTimeout(timer)
    }
  }
}
