import { mkdtempSync, rmSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { buildOge } from '../../scripts/oge/build.mjs'

test('OGE imports no Electron', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oge-'))
  try {
    const { metafile } = await buildOge(join(dir, 'oge.mjs'))
    const outside = Object.values(metafile.outputs).flatMap((output) =>
      output.imports.map((entry) => entry.path)
    )
    expect(outside.filter((path) => !isBuiltin(path))).toEqual([])
    expect(
      Object.keys(metafile.inputs).filter((path) => /electron|src\/renderer/.test(path))
    ).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
