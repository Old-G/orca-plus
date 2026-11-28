import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  envHasName,
  formatEnvValue,
  resolveEnvTarget,
  upsertEnvLine,
  writeEnvSecret
} from './secret-env-file'

const FAKE = 'fake-not-a-secret-123'

describe('secret-env-file', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'secret-env-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('creates .env at mode 600 with one line', async () => {
    const path = await resolveEnvTarget(dir)
    expect(path).toBe(join(dir, '.env'))
    expect(await writeEnvSecret(path, 'API_KEY', FAKE)).toEqual({ replaced: false })
    expect(await readFile(path, 'utf8')).toBe(`API_KEY=${FAKE}\n`)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('keeps both secrets when two writes to one file run at once', async () => {
    const path = join(dir, '.env')
    await Promise.all([
      writeEnvSecret(path, 'ONE', FAKE),
      writeEnvSecret(path, 'TWO', FAKE),
      writeEnvSecret(path, 'THREE', FAKE)
    ])
    const text = await readFile(path, 'utf8')
    expect(text).toContain(`ONE=${FAKE}`)
    expect(text).toContain(`TWO=${FAKE}`)
    expect(text).toContain(`THREE=${FAKE}`)
  })

  it('replaces every line of the name, keeps export and other lines, tightens 644 to 600', async () => {
    const path = join(dir, '.env')
    await writeFile(path, '# head\nexport API_KEY=old\nOTHER=1\nAPI_KEY = older\nAPI_KEY_2=keep', {
      mode: 0o644
    })
    expect(envHasName(await readFile(path, 'utf8'), 'API_KEY')).toBe(true)
    expect(await writeEnvSecret(path, 'API_KEY', FAKE)).toEqual({ replaced: true })
    expect(await readFile(path, 'utf8')).toBe(
      `# head\nexport API_KEY=${FAKE}\nOTHER=1\nAPI_KEY=${FAKE}\nAPI_KEY_2=keep`
    )
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('appends after a file without a trailing newline', () => {
    expect(upsertEnvLine('A=1', 'B', 'x')).toEqual({ text: 'A=1\nB=x\n', replaced: false })
    expect(envHasName('API_KEY_2=1', 'API_KEY')).toBe(false)
  })

  it('writes a linked .env at its target and keeps the link', async () => {
    const main = join(dir, 'main')
    const worktree = join(dir, 'wt')
    await mkdir(main)
    await mkdir(worktree)
    await writeFile(join(main, '.env'), 'A=1\n', { mode: 0o600 })
    await symlink(join(main, '.env'), join(worktree, '.env'))
    const target = await resolveEnvTarget(worktree)
    expect(target).toBe(join(await realpath(main), '.env'))
    await writeEnvSecret(target, 'B', FAKE)
    expect((await lstat(join(worktree, '.env'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(main, '.env'), 'utf8')).toBe(`A=1\nB=${FAKE}\n`)
  })

  it('a dangling .env link names the file to create', async () => {
    await symlink('missing/.env', join(dir, '.env'))
    expect(await readlink(join(dir, '.env'))).toBe('missing/.env')
    expect(await resolveEnvTarget(dir)).toBe(join(dir, 'missing', '.env'))
  })

  it('quotes values the way dotenv, compose and shells read them', () => {
    expect(formatEnvValue('sk-abc_1.2/3:4@5+6,7=8%9')).toBe('sk-abc_1.2/3:4@5+6,7=8%9')
    expect(formatEnvValue('has space $x')).toBe("'has space $x'")
    expect(formatEnvValue(`it's "q" $x \\`)).toBe(`"it's \\"q\\" \\$x \\\\"`)
    expect(formatEnvValue('#hash')).toBe("'#hash'")
  })

  it('a failed write removes its temp file and never quotes the value', async () => {
    const path = join(dir, 'no-such-dir', '.env')
    const error = await writeEnvSecret(path, 'A', FAKE).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(String((error as Error).message)).not.toContain(FAKE)
    expect(JSON.stringify(error)).not.toContain(FAKE)
  })
})
