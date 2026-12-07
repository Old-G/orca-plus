// Codex 07.12 r2: only a missing HQ autonomy.yaml takes the fallback levels; an unreadable one is refused.
import { describe, expect, it } from 'vitest'
import { hqCodexFixLevelFor, hqCodexFixRefused } from '../../shared/hq-autonomy'
import { readHqAutonomyConfig } from './hq-autonomy-file'

const failing = (code: string) => async (): Promise<string> => {
  throw Object.assign(new Error(code), { code })
}

describe('readHqAutonomyConfig', () => {
  it('a missing file gives the fallback, an unreadable one refuses fixing chats (level 0)', async () => {
    const missing = await readHqAutonomyConfig('/hq/autonomy.yaml', failing('ENOENT'))
    expect(hqCodexFixRefused(missing)).toBe(false)
    expect(hqCodexFixLevelFor(missing, 'acme-api')).toBeGreaterThan(0)
    const locked = await readHqAutonomyConfig('/hq/autonomy.yaml', failing('EACCES'))
    expect(hqCodexFixRefused(locked)).toBe(true)
    expect(hqCodexFixLevelFor(locked, 'acme-api')).toBe(0)
  })

  it('reads a file that is there as before', async () => {
    const config = await readHqAutonomyConfig('/hq/autonomy.yaml', async () => 'codex_fix: 3\n')
    expect(hqCodexFixLevelFor(config, 'acme-api')).toBe(3)
  })
})
