// Custom build (native-chat-titles)
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const failReaddir = vi.hoisted(() => ({ path: '' }))

vi.mock('../transcript-filesystem/wsl-transcript-fs-access', async () => {
  const { readdir, stat } = await import('node:fs/promises')
  return {
    wslGatedReaddir: (dirPath: string) =>
      dirPath === failReaddir.path
        ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
        : readdir(dirPath, { withFileTypes: true }),
    wslGatedStat: stat
  }
})

import { findWslSessionPath } from './wsl-session-path-scan'

describe('findWslSessionPath', () => {
  let root: string
  const sessionId = '01a1873b-dd61-7641-926c-60dddd810887'

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'wsl-session-scan-'))
  })

  afterEach(() => {
    failReaddir.path = ''
    return rm(root, { recursive: true, force: true })
  })

  // Custom build (native-chat-titles): a title lookup must not take an unreadable share for a miss.
  it('reports an I/O error to a strict lookup and an empty result to a lenient one', async () => {
    const dir = join(root, '-bucket')
    await mkdir(dir, { recursive: true })
    failReaddir.path = dir
    await expect(findWslSessionPath('claude', root, sessionId)).resolves.toBeNull()
    await expect(
      findWslSessionPath('claude', root, sessionId, undefined, false, true)
    ).rejects.toThrow('EIO')
  })

  it('still finds a transcript in another bucket when a strict walk hits an unreadable one', async () => {
    const broken = join(root, '-broken')
    const healthy = join(root, '-healthy')
    await mkdir(broken, { recursive: true })
    await mkdir(healthy, { recursive: true })
    const transcript = join(healthy, `${sessionId}.jsonl`)
    await writeFile(transcript, '{}\n')
    failReaddir.path = broken
    await expect(
      findWslSessionPath('claude', root, sessionId, undefined, false, true)
    ).resolves.toBe(transcript)
  })
})
