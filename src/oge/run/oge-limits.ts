import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const MB = 1024 * 1024
export const MAX_RSS_MB = 200
export const MAX_SWAP_MB = 12 * 1024

export type OgeUsage = { rssMb: number; swapMb: number | null }

/** Why OGE must stop now, or null. */
export function stopReason(home: string, usage: OgeUsage): string | null {
  if (existsSync(join(home, 'STOP'))) {
    return 'STOP file'
  }
  if (usage.rssMb > MAX_RSS_MB) {
    return `memory ${usage.rssMb} MB is over ${MAX_RSS_MB} MB`
  }
  if (usage.swapMb !== null && usage.swapMb > MAX_SWAP_MB) {
    return `swap ${usage.swapMb} MB is over ${MAX_SWAP_MB} MB`
  }
  return null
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
