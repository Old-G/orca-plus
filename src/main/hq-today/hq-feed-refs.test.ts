import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readBranchRefsStamp, readGitConfigStamp } from './hq-feed-refs'

const blocked = vi.hoisted(() => ({ value: null as null | { distro: string; state: string } }))
vi.mock('../wsl/filesystem/wsl-path-blocked-distro', () => ({
  blockedWslDistroForPath: async () => blocked.value
}))

describe('readBranchRefsStamp', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const repo = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'hq-feed-refs-'))
    dirs.push(root)
    mkdirSync(join(root, 'main', '.git', 'refs', 'heads', 'Old-G'), { recursive: true })
    writeFileSync(join(root, 'main', '.git', 'refs', 'heads', 'main'), 'a'.repeat(40))
    writeFileSync(join(root, 'main', '.git', 'packed-refs'), '# pack-refs\n')
    return root
  }

  it('changes when a branch moves, is added or the refs are packed, and is shared by worktrees', async () => {
    const root = repo()
    const main = join(root, 'main')
    const heads = join(main, '.git', 'refs', 'heads')
    const first = await readBranchRefsStamp(main)
    expect(first).toMatch(/^[0-9a-f]{40}$/)
    expect(await readBranchRefsStamp(main)).toBe(first)

    // A linked worktree: `.git` is a file pointing at .git/worktrees/<name>, whose commondir is ../..
    const linked = join(root, 'linked')
    mkdirSync(join(main, '.git', 'worktrees', 'linked'), { recursive: true })
    writeFileSync(join(main, '.git', 'worktrees', 'linked', 'commondir'), '../..\n')
    mkdirSync(linked)
    writeFileSync(join(linked, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'linked')}\n`)
    expect(await readBranchRefsStamp(linked)).toBe(first)

    writeFileSync(join(heads, 'main'), 'b'.repeat(40))
    utimesSync(join(heads, 'main'), new Date(), new Date(Date.now() + 5_000))
    const moved = await readBranchRefsStamp(main)
    expect(moved).not.toBe(first)

    writeFileSync(join(heads, 'Old-G', 'feature'), 'c'.repeat(40))
    const added = await readBranchRefsStamp(main)
    expect(added).not.toBe(moved)

    writeFileSync(join(main, '.git', 'packed-refs'), '# pack-refs\nccc refs/heads/x\n')
    expect(await readBranchRefsStamp(main)).not.toBe(added)
  })

  it('is null where it cannot tell — no .git, or no refs/heads (reftable)', async () => {
    const root = repo()
    expect(await readBranchRefsStamp(join(root, 'nowhere'))).toBeNull()
    rmSync(join(root, 'main', '.git', 'refs'), { recursive: true })
    expect(await readBranchRefsStamp(join(root, 'main'))).toBeNull()
  })

  it('reads nothing while a WSL distro behind the repo is stopped', async () => {
    const root = repo()
    const main = join(root, 'main')
    writeFileSync(join(main, '.git', 'config'), '[core]\n')
    expect(await readGitConfigStamp(main)).not.toBeNull()
    expect(await readBranchRefsStamp(main)).not.toBeNull()
    blocked.value = { distro: 'Ubuntu', state: 'stopped' }
    try {
      expect(await readGitConfigStamp(main)).toBeNull()
      expect(await readBranchRefsStamp(main)).toBeNull()
    } finally {
      blocked.value = null
    }
  })
})
