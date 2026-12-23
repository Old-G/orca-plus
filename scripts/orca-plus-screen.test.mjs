import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  filesNeedingFullShip,
  installOverlay,
  overlayCommit,
  pruneOverlays
} from './orca-plus-screen.mjs'

const MAIN = 'a'.repeat(40)
const SCREEN = 'b'.repeat(40)
let dir

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-screen-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('orca-plus-screen', () => {
  it('lets only the renderer and files outside the package through', () => {
    expect(
      filesNeedingFullShip([
        'src/renderer/src/App.tsx',
        'src/main/window/a.test.ts',
        'docs/x.md',
        'REVIEW.md',
        'scripts/orca-plus-ship.sh',
        'resources/hq-skills/a/SKILL.md',
        'scripts/orca-plus-worktree-sweep.mjs',
        'scripts/orca-plus-rollback-copies.mjs',
        'src/shared/contract.ts',
        'src/main/index.ts',
        'src/preload/index.ts',
        'pnpm-lock.yaml',
        'mobile/app.tsx',
        'electron.vite.config.ts'
      ])
    ).toEqual([
      'resources/hq-skills/a/SKILL.md',
      'scripts/orca-plus-worktree-sweep.mjs',
      'scripts/orca-plus-rollback-copies.mjs',
      'src/shared/contract.ts',
      'src/main/index.ts',
      'src/preload/index.ts',
      'pnpm-lock.yaml',
      'mobile/app.tsx',
      'electron.vite.config.ts'
    ])
  })

  it('installs a whole build and forgets it once another main is installed', () => {
    const built = join(dir, 'built')
    const root = join(dir, 'overlay')
    mkdirSync(join(built, '.vite'), { recursive: true })
    writeFileSync(join(built, 'index.html'), '')
    const name = installOverlay({ root, built, rendererCommit: SCREEN, mainCommit: MAIN, stamp: 1 })
    expect(existsSync(join(root, name, 'index.html'))).toBe(true)
    expect(existsSync(join(root, name, '.vite'))).toBe(false)
    expect(overlayCommit(root, MAIN)).toBe(SCREEN)
    expect(overlayCommit(root, 'c'.repeat(40))).toBeNull()
  })

  it('prunes only its own older builds', () => {
    for (const name of ['aaaaaaaaaaaa-1', 'bbbbbbbbbbbb-2', 'cccccccccccc-3', 'notes']) {
      mkdirSync(join(dir, name))
    }
    pruneOverlays(dir, 'cccccccccccc-3')
    expect(readdirSync(dir).sort()).toEqual(['bbbbbbbbbbbb-2', 'cccccccccccc-3', 'notes'])
  })
})
