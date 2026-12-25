import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildOrcadEntry, findNonAsciiSource } from './orcad-entry-build.mjs'

const outDir = mkdtempSync(join(tmpdir(), 'orcad-entry-'))
afterAll(() => rmSync(outDir, { recursive: true, force: true }))

describe('buildOrcadEntry', () => {
  it('bundles the real server entry as ASCII', async () => {
    const outfile = join(outDir, 'orcad.js')
    await buildOrcadEntry(outfile)
    const source = readFileSync(outfile, 'utf8')
    expect(source.length).toBeGreaterThan(1_000_000)
    expect(findNonAsciiSource(source)).toBeNull()
  }, 120_000)
})
