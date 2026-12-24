// Custom build (oge-hint): reads the small file OGE keeps while its `cardHint` switch is on. No file, an old
// one or one of another shape means no hints: OGE is off, stopped or of another version.
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OgeHint, OgeHints } from '../../shared/oge-hint'

const MAX_BYTES = 256 * 1024
/** OGE writes it every 12 s. */
const MAX_AGE_MS = 2 * 60_000

export const ogeHintsFile = (): string =>
  join(homedir(), 'Library', 'Application Support', 'og-plus', 'hints.json')

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isName = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

function isHint(value: unknown): value is OgeHint {
  return (
    isRecord(value) &&
    (value.trust === 'sort' ||
      ((value.trust === 'exact' || value.trust === 'hint') && typeof value.chat === 'string')) &&
    isName(value.chat) &&
    isName(value.name)
  )
}

export async function readOgeHints(file = ogeHintsFile(), now = Date.now()): Promise<OgeHints> {
  try {
    const handle = await open(file, 'r')
    let text: string
    try {
      const { size } = await handle.stat()
      if (size > MAX_BYTES) {
        return {}
      }
      text = await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
    const saved: unknown = JSON.parse(text)
    if (
      !isRecord(saved) ||
      saved.v !== 1 ||
      typeof saved.at !== 'number' ||
      Math.abs(now - saved.at) > MAX_AGE_MS ||
      !isRecord(saved.hints)
    ) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(saved.hints).filter((entry): entry is [string, OgeHint] => isHint(entry[1]))
    )
  } catch {
    return {}
  }
}
