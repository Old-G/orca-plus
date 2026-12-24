import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const MB = 1024 * 1024
export const MAX_RSS_MB = 200
export const MAX_SWAP_MB = 12 * 1024

export type OgeUsage = { rssMb: number; swapMb: number | null }

/** `maxSwapMb` in config.json moves the limit; read anew each time, so no restart. */
function maxSwapMb(home: string): number {
  try {
    const saved = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as {
      maxSwapMb?: unknown
    }
    return typeof saved.maxSwapMb === 'number' && saved.maxSwapMb > 0
      ? saved.maxSwapMb
      : MAX_SWAP_MB
  } catch {
    return MAX_SWAP_MB
  }
}

/** Well under the limit (10 GB of 12), so OGE does not come and go at the edge. Unknown is not fallen. */
export function swapFell(home: string, usage: OgeUsage): boolean {
  return usage.swapMb !== null && usage.swapMb <= (maxSwapMb(home) * 5) / 6
}

/** Why OGE must stop now, or null. */
export function stopReason(home: string, usage: OgeUsage): string | null {
  if (existsSync(join(home, 'STOP'))) {
    return 'STOP file'
  }
  if (usage.rssMb > MAX_RSS_MB) {
    return `memory ${usage.rssMb} MB is over ${MAX_RSS_MB} MB`
  }
  const maxSwap = maxSwapMb(home)
  if (usage.swapMb !== null && usage.swapMb > maxSwap) {
    return `swap ${usage.swapMb} MB is over ${maxSwap} MB`
  }
  return null
}

/** Its own limits, by the words of `stopReason`; the rest is by hand: a STOP file or a signal. */
export function ownLimit(stopped: string): 'swap' | 'memory' | null {
  return stopped.startsWith('swap ') ? 'swap' : stopped.startsWith('memory ') ? 'memory' : null
}

export function parseSwapUsedMb(text: string): number | null {
  const used = /used = ([\d.]+)([MG])/.exec(text)
  return used ? Math.round(Number(used[1]) * (used[2] === 'G' ? 1024 : 1)) : null
}

export async function readUsage(): Promise<OgeUsage> {
  const rssMb = Math.round(process.memoryUsage.rss() / MB)
  if (process.platform !== 'darwin') {
    return { rssMb, swapMb: null }
  }
  const swap = await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'vm.swapusage']).catch(
    () => null
  )
  return { rssMb, swapMb: swap ? parseSwapUsedMb(swap.stdout) : null }
}
