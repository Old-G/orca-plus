import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const wslGatedStatMock = vi.hoisted(() => vi.fn())
const failReaddir = vi.hoisted(() => ({ path: '' }))

vi.mock('../transcript-filesystem/wsl-transcript-fs-access', async () => {
  const { readdir, stat } = await import('node:fs/promises')
  return {
    wslGatedReaddir: (dirPath: string) =>
      dirPath === failReaddir.path
        ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
        : readdir(dirPath, { withFileTypes: true }),
    wslGatedStat: (...args: [string, string, AbortSignal | undefined]) => {
      wslGatedStatMock(...args)
      const [filePath, , signal] = args
      signal?.throwIfAborted()
      return stat(filePath)
    }
  }
})

import { findWslSessionPath } from './wsl-session-path-scan'

describe('findWslSessionPath', () => {
  let root: string
  const sessionId = '01a1873b-dd61-7641-926c-60dddd810887'

  beforeEach(async () => {
    wslGatedStatMock.mockClear()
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

  it('discovers .jsonl.zst rollouts via wslGatedStat when includeCompressed is enabled and prefers the newer twin', async () => {
    const dir = join(root, '2026', '10', '29')
    await mkdir(dir, { recursive: true })
    const plain = join(dir, `rollout-2026-10-29T16-06-51-${sessionId}.jsonl`)
    const zst = `${plain}.zst`
    await writeFile(zst, 'compressed')
    await utimes(zst, 2_000, 2_000)

    expect(await findWslSessionPath('codex', root, sessionId)).toBeNull()
    expect(wslGatedStatMock).not.toHaveBeenCalled()

    const controller = new AbortController()
    expect(await findWslSessionPath('codex', root, sessionId, controller.signal, true)).toBe(zst)
    expect(wslGatedStatMock).toHaveBeenCalledWith(zst, 'scan', controller.signal)
    expect(wslGatedStatMock).toHaveBeenCalledWith(plain, 'scan', controller.signal)

    await writeFile(plain, 'stale')
    await utimes(plain, 1_000, 1_000)
    expect(await findWslSessionPath('codex', root, sessionId, controller.signal, true)).toBe(zst)

    await writeFile(plain, 'newer')
    await utimes(plain, 3_000, 3_000)
    expect(await findWslSessionPath('codex', root, sessionId, controller.signal, true)).toBe(plain)
  })

  it('aborts twin resolution when the caller signal aborts during WSL stat', async () => {
    const dir = join(root, '2026', '10', '29')
    await mkdir(dir, { recursive: true })
    const zst = join(dir, `rollout-2026-10-29T16-06-51-${sessionId}.jsonl.zst`)
    await writeFile(zst, 'compressed')

    const controller = new AbortController()
    wslGatedStatMock.mockImplementationOnce(() => {
      controller.abort(new Error('scan-cancelled'))
    })

    await expect(
      findWslSessionPath('codex', root, sessionId, controller.signal, true)
    ).rejects.toThrow('scan-cancelled')
  })
})
