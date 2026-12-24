import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ownLimit, readUsage, swapFell, type OgeUsage } from './oge-limits'
import type { OgeHealth } from './oge-loop'
import { showNotice } from './oge-notice'

const MINUTE_MS = 60_000
const LONGEST_WAIT_MS = 60 * MINUTE_MS
const STEADY_LOOKS = 5
/** Any code but 0: launchd starts a fresh process, and only that gives the memory back. */
export const START_ME_AGAIN = 75

/** One time OGE stopped by itself; lasts until the owner has heard that it is back. */
type OgeDown = {
  kind: 'swap' | 'memory' | 'error' | 'cut'
  why: string
  since: number
  /** When the owner heard of it. */
  told: number | null
  backAt: number | null
  /** Falls in a row, each less than an hour after the last return. */
  falls: number
  notBefore: number
  version: string
}
export type OgeLife = { running: boolean; down: OgeDown | null }

const lifeFile = (home: string): string => join(home, 'life.json')

export function readLife(home: string): OgeLife {
  try {
    const saved = JSON.parse(readFileSync(lifeFile(home), 'utf8')) as Partial<OgeLife> | null
    return { running: saved?.running === true, down: saved?.down ?? null }
  } catch {
    return { running: false, down: null }
  }
}

const clock = (at: number): string =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/**
 * Runs OGE and brings it back after a stop of its own: over a limit, an error, a cut-off process.
 * The owner hears once that it is down and once that it is back. A stop by hand is final and silent.
 * Returns the exit code.
 */
export async function keepRunning(
  home: string,
  version: string,
  run: (onLook: (health: OgeHealth) => Promise<void>) => Promise<string>,
  options: {
    usage?: () => Promise<OgeUsage>
    tell?: (title: string, body: string) => Promise<boolean>
    minuteMs?: number
  } = {}
): Promise<number> {
  const { usage = readUsage, tell = showNotice, minuteMs = MINUTE_MS } = options
  mkdirSync(home, { recursive: true, mode: 0o700 })
  let life = readLife(home)
  // On a full disk the file stays old, and only this process remembers what was said.
  let inFile = true
  const save = (next: OgeLife): void => {
    life = next
    try {
      writeFileSync(`${lifeFile(home)}.tmp`, JSON.stringify(life), { mode: 0o600 })
      renameSync(`${lifeFile(home)}.tmp`, lifeFile(home))
      inFile = true
    } catch (error) {
      inFile = false
      console.error(`oge life: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const log = (line: string): void => console.log(`${new Date().toISOString()} oge ${line}`)

  let signal: string | null = null
  let wake = (): void => {}
  const onSignal = (name: NodeJS.Signals): void => {
    signal = name
    wake()
  }
  const byHand = (): string | null => (existsSync(join(home, 'STOP')) ? 'STOP file' : signal)

  const leave = (why: string): number => {
    // After a signal (an update, a reboot) the next process goes on with the same stop.
    save({ running: false, down: why === 'STOP file' ? null : life.down })
    log(`stopped: ${why}`)
    return 0
  }

  const fall = (kind: OgeDown['kind'], why: string): void => {
    const now = Date.now()
    const { down } = life
    const again = down && (down.backAt === null || now - down.backAt < 60 * minuteMs)
    const falls = again ? down.falls + 1 : 1
    // A cut-off process has been started anew already, so the first time it need not wait.
    const waitMs =
      kind === 'cut' && falls === 1 ? 0 : Math.min(minuteMs * 2 ** (falls - 1), LONGEST_WAIT_MS)
    const open = down?.backAt === null ? down : { since: now, told: null, backAt: null }
    log(`down: ${why}`)
    save({
      running: false,
      down: { ...open, kind, why, falls, notBefore: now + waitMs, version }
    })
  }

  /**
   * Written down only when macOS took it. A process killed in that instant says it twice: macOS gives a script no
   * notice id to compare, and a second notice does less harm than silence.
   */
  const sayOnce = async (said: OgeDown, title: string, body: string): Promise<void> => {
    if (await tell(title, body)) {
      save({ ...life, down: said })
      log(`told: ${title}`)
    }
  }

  /** Says once that OGE is down. */
  const tellDown = async (): Promise<void> => {
    const { down } = life
    if (down?.told !== null) {
      return
    }
    const when = down.kind === 'swap' ? 'when swap is down' : 'soon'
    const why = down.why.charAt(0).toUpperCase() + down.why.slice(1, 200)
    const body = `${why}. It starts again by itself ${when}.`
    await sayOnce({ ...down, told: Date.now() }, 'OGE stopped', body)
  }

  const mayStart = async (down: OgeDown): Promise<boolean> => {
    const left = down.notBefore - Date.now()
    // A new version may be the cure; a wait longer than any we set means the clock moved.
    const due = left <= 0 || left > LONGEST_WAIT_MS || down.version !== version
    return due && (down.kind !== 'swap' || swapFell(home, await usage()))
  }

  /** Until OGE may start again; a stop by hand comes first. */
  const rest = async (): Promise<string | null> => {
    for (;;) {
      if (byHand()) {
        return byHand()
      }
      await tellDown()
      if (!byHand() && (await mayStart(life.down!))) {
        return byHand()
      }
      if (!signal) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, minuteMs)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
    }
  }

  /** Looks in a row that read everything. */
  let full = 0
  const onLook = async (health: OgeHealth): Promise<void> => {
    full = health.passes > 0 && health.last.complete ? full + 1 : 0
    const { down } = life
    if (down?.backAt === null && full > 0 && full % STEADY_LOOKS === 0) {
      const body = `It was down from ${clock(down.since)}: ${down.why}.`
      await sayOnce({ ...down, backAt: Date.now() }, 'OGE is back', body)
    }
  }

  process.on('SIGTERM', onSignal)
  process.on('SIGINT', onSignal)
  try {
    if (life.running) {
      fall('cut', 'the process was cut off')
    }
    for (;;) {
      const left = life.down && life.down.backAt === null ? await rest() : null
      if (left) {
        return leave(left)
      }
      save({ ...life, running: true })
      let kind: OgeDown['kind'] | null
      let why: string
      try {
        why = await run(onLook)
        kind = ownLimit(why)
      } catch (error) {
        why = error instanceof Error ? error.message : String(error)
        kind = 'error'
      }
      const hand = byHand()
      if (hand || kind === null) {
        return leave(hand ?? why)
      }
      fall(kind, why)
      if (kind === 'memory') {
        await tellDown()
        const late = byHand()
        if (late) {
          return leave(late)
        }
        // Why asked: a fresh process knows only the file, and would say it all again.
        if (inFile) {
          return START_ME_AGAIN
        }
      }
    }
  } finally {
    process.off('SIGTERM', onSignal)
    process.off('SIGINT', onSignal)
  }
}
