import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { scriptTextAt } from './outgoing-script-text'

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'script-text-'))
  writeFileSync(join(dir, 'fix.sh'), 'docker ps\n')
  writeFileSync(join(dir, 'long.sh'), 'a'.repeat(64 * 1024 + 1))
  writeFileSync(join(dir, 'binary'), Buffer.from([0x23, 0x00, 0xff]))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('reads a short text file and calls anything else unread', () => {
  expect(scriptTextAt(dir, 'fix.sh')).toBe('docker ps\n')
  expect(scriptTextAt(null, join(dir, 'fix.sh'))).toBe('docker ps\n')
  expect(scriptTextAt(null, 'fix.sh')).toBeNull()
  for (const path of ['gone.sh', '.', 'long.sh', 'binary']) {
    expect(scriptTextAt(dir, path), path).toBeNull()
  }
})
