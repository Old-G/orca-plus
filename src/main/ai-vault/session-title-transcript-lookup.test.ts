// Custom build (native-chat-titles): the title lookup against a real directory tree, counting disk calls.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as FsPromisesModule from 'node:fs/promises'
import type * as OsModule from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  home: '',
  profileDirs: [] as string[],
  lstat: 0,
  readdir: 0,
  realpath: 0,
  failLstat: '',
  failReaddir: ''
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof OsModule>()
  const homedir = (): string => state.home || actual.homedir()
  return { ...actual, homedir, default: { ...actual, homedir } }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  const wrapped = {
    ...actual,
    lstat: ((...args: Parameters<typeof actual.lstat>) => {
      state.lstat++
      if (state.failLstat && String(args[0]) === state.failLstat) {
        return Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
      }
      return actual.lstat(...args)
    }) as typeof actual.lstat,
    realpath: ((...args: Parameters<typeof actual.realpath>) => {
      state.realpath++
      return actual.realpath(...args)
    }) as typeof actual.realpath,
    readdir: ((...args: Parameters<typeof actual.readdir>) => {
      state.readdir++
      if (state.failReaddir && String(args[0]) === state.failReaddir) {
        return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
      }
      return actual.readdir(...args)
    }) as typeof actual.readdir
  }
  return { ...wrapped, default: wrapped }
})
vi.mock(
  '../claude-accounts/profiles/routing/claude-profile-installed-router',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    claudeProfileHistoryDirs: () => state.profileDirs
  })
)

const { createTitleTranscriptPathResolver } = await import('./session-title-transcript-path')
const { encodeClaudeProjectPaths } = await import('./scanners/claude/claude-project-dir-encoding')

const BUCKETS = 200
const ID = 'aaaaaaaa-1111-2222-3333-444444444444'
let base = ''
let primary = ''
let other = ''
let savedConfigDir: string | undefined
let clock = 0

const resolver = () => createTitleTranscriptPathResolver({ now: () => clock })
const request = (sessionId = ID) => ({ agent: 'claude' as const, sessionId })
function resetCounts(): void {
  state.lstat = 0
  state.readdir = 0
  state.realpath = 0
}
function addTranscript(root: string, bucket: string, id = ID): string {
  mkdirSync(join(root, bucket), { recursive: true })
  const path = join(root, bucket, `${id}.jsonl`)
  writeFileSync(path, '{}\n')
  return path
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'orca-title-lookup-'))
  primary = join(base, 'cfg', 'projects')
  other = join(base, 'other', 'projects')
  mkdirSync(other, { recursive: true })
  for (let i = 0; i < BUCKETS; i++) {
    mkdirSync(join(primary, `-bucket-${i}`), { recursive: true })
  }
  // The default home and two profiles reach the same projects dir through symlinks.
  state.home = join(base, 'home')
  mkdirSync(join(state.home, '.claude'), { recursive: true })
  symlinkSync(primary, join(state.home, '.claude', 'projects'), 'junction')
  const profileDirs = ['p1', 'p2'].map((name) => join(base, name, 'projects'))
  for (const dir of profileDirs) {
    mkdirSync(join(dir, '..'), { recursive: true })
    symlinkSync(primary, dir, 'junction')
  }
  state.profileDirs = [...profileDirs, other]
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = join(base, 'cfg')
  clock = 1_000_000
  resetCounts()
})

afterEach(() => {
  if (savedConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = savedConfigDir
  }
  state.home = ''
  state.profileDirs = []
  state.failLstat = ''
  state.failReaddir = ''
  rmSync(base, { recursive: true, force: true })
})

describe('title transcript lookup disk work', () => {
  it('sweeps a root reached through several symlinks once per miss', async () => {
    const lookup = resolver()
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    // Five roots: config dir, home and two profiles are one directory (listed once), plus a second real root.
    expect(state.readdir).toBe(2)
    expect(state.lstat).toBeGreaterThanOrEqual(BUCKETS)
    expect(state.lstat).toBeLessThan(BUCKETS + 10)
  })

  it('remembers a found transcript without touching the disk again', async () => {
    const path = addTranscript(primary, '-bucket-150')
    const lookup = resolver()
    await expect(lookup(request(), undefined)).resolves.toBe(path)
    const firstSweep = state.lstat
    expect(firstSweep).toBeGreaterThan(0)
    resetCounts()
    await expect(lookup(request(), undefined)).resolves.toBe(path)
    expect(state.lstat + state.readdir).toBe(0)
  })

  it('does not sweep again for a missing id until its backoff has passed', async () => {
    const lookup = resolver()
    await lookup(request(), undefined)
    expect(state.lstat).toBeGreaterThanOrEqual(BUCKETS)

    resetCounts()
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    expect(state.lstat + state.readdir).toBe(0)

    clock += 4_999
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    expect(state.lstat + state.readdir).toBe(0)

    clock += 1
    await lookup(request(), undefined)
    expect(state.lstat).toBeGreaterThanOrEqual(BUCKETS)

    // The second miss doubles the wait to 10 s.
    resetCounts()
    clock += 9_999
    await lookup(request(), undefined)
    expect(state.lstat + state.readdir).toBe(0)
    clock += 1
    await lookup(request(), undefined)
    expect(state.lstat).toBeGreaterThanOrEqual(BUCKETS)
  })

  it('caps the wait at ten minutes', async () => {
    const lookup = resolver()
    for (let i = 0; i < 12; i++) {
      clock += 60 * 60_000
      await lookup(request(), undefined)
    }
    resetCounts()
    clock += 10 * 60_000 - 1
    await lookup(request(), undefined)
    expect(state.lstat + state.readdir).toBe(0)
    clock += 1
    await lookup(request(), undefined)
    expect(state.lstat).toBeGreaterThanOrEqual(BUCKETS)
  })

  it('finds a transcript created during the backoff through the launch directory, with no sweep', async () => {
    const lookup = resolver()
    await lookup(request(), undefined)
    const cwd = join(base, 'work', 'repo')
    const bucket = encodeClaudeProjectPaths(cwd)[0]!
    const created = addTranscript(primary, bucket)
    resetCounts()
    await expect(lookup(request(), undefined, { cwd })).resolves.toBe(created)
    expect(state.readdir).toBe(0)
    expect(state.lstat).toBeLessThanOrEqual(4)
  })

  it('does not sweep during the backoff when the launch directory has no transcript', async () => {
    const lookup = resolver()
    await lookup(request(), undefined)
    resetCounts()
    await expect(
      lookup(request(), undefined, { cwd: join(base, 'work', 'none') })
    ).resolves.toBeNull()
    expect(state.readdir).toBe(0)
    expect(state.lstat).toBeLessThanOrEqual(4)
  })
})

describe('title transcript lookup failures', () => {
  it('does not remember an aborted lookup as a miss', async () => {
    const lookup = resolver()
    const controller = new AbortController()
    controller.abort()
    await expect(lookup(request(), controller.signal)).resolves.toBeNull()
    resetCounts()
    const path = addTranscript(primary, '-bucket-7')
    await expect(lookup(request(), undefined)).resolves.toBe(path)
    expect(state.lstat).toBeGreaterThan(0)
  })

  it('does not remember an abort that lands during the sweep as a miss', async () => {
    const lookup = resolver()
    const controller = new AbortController()
    const pending = lookup(request(), controller.signal)
    controller.abort()
    await expect(pending).resolves.toBeNull()
    const path = addTranscript(primary, '-bucket-3')
    await expect(lookup(request(), undefined)).resolves.toBe(path)
  })

  it('retries soon, without growing the wait, after a sweep hit an I/O error', async () => {
    const lookup = resolver()
    // A confirmed miss; the next sweep is due in 5 s and, missing again, would wait 10 s.
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    clock += 5_000
    state.failLstat = join(primary, '-bucket-5', `${ID}.jsonl`)
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    state.failLstat = ''
    const path = addTranscript(primary, '-bucket-5')
    clock += 5_000
    await expect(lookup(request(), undefined)).resolves.toBe(path)
  })

  it('keeps sweeping a root past a bucket whose probe fails', async () => {
    state.failLstat = join(primary, '-bucket-0', `${ID}.jsonl`)
    const path = addTranscript(primary, '-bucket-150')
    await expect(resolver()(request(), undefined)).resolves.toBe(path)
  })

  it('does not resolve later roots once the first one has the transcript', async () => {
    const path = addTranscript(primary, '-bucket-7')
    await expect(resolver()(request(), undefined)).resolves.toBe(path)
    expect(state.realpath).toBe(1)
  })

  it('retries soon after a miss when the WSL distro list was not confirmed', async () => {
    const lookup = createTitleTranscriptPathResolver({
      now: () => clock,
      wslConfirmed: () => Promise.resolve(false)
    })
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    clock += 5_000
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    resetCounts()
    clock += 5_000
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    expect(state.lstat).toBeGreaterThanOrEqual(BUCKETS)
  })

  it('does not remember a miss when the lookup is cancelled during the WSL check', async () => {
    const controller = new AbortController()
    const lookup = createTitleTranscriptPathResolver({
      now: () => clock,
      wslConfirmed: () => {
        controller.abort()
        return Promise.resolve(true)
      }
    })
    await expect(lookup(request(), controller.signal)).resolves.toBeNull()
    const path = addTranscript(primary, '-bucket-9')
    await expect(lookup(request(), undefined)).resolves.toBe(path)
  })

  it('keeps searching the other roots when one cannot be listed', async () => {
    state.failReaddir = primary
    const path = addTranscript(other, '-bucket-x')
    await expect(resolver()(request(), undefined)).resolves.toBe(path)
  })

  it('retries soon after a sweep that could not list a root, not after the doubled wait', async () => {
    const lookup = resolver()
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    clock += 5_000
    state.failReaddir = primary
    await expect(lookup(request(), undefined)).resolves.toBeNull()
    state.failReaddir = ''
    const path = addTranscript(primary, '-bucket-5')
    clock += 5_000
    await expect(lookup(request(), undefined)).resolves.toBe(path)
  })
})
