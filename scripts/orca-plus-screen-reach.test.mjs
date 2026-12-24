import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requireGreenTypes, whoTakes } from './orca-plus-screen-reach.mjs'

const SHARED = 'src/shared/views/card.ts'
const SCREEN_FILE = 'src/renderer/src/App.tsx'
let dir
let repo

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
function write(files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), text)
  }
  git('add', '-A')
  git('commit', '-qm', 'change')
  return git('rev-parse', 'HEAD')
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-reach-')))
  repo = join(dir, 'repo')
  execFileSync('git', ['init', '-q', repo])
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

// Each builds an import graph.
describe('who takes a shared file', { timeout: 20_000 }, () => {
  const blockedBy = async (files, file = SHARED) => {
    const { blocked } = await whoTakes(
      repo,
      write({ 'src/main/index.ts': '', [SCREEN_FILE]: `import '../../shared/views'`, ...files }),
      [file]
    )
    return blocked.get(file)
  }

  it.each([
    ['src/preload/index.ts', '../shared/views/card'],
    ['src/cli/index.ts', '../shared/views/card'],
    ['src/wsl-guest/index.ts', '../shared/views/card'],
    ['config/build-plugins/plugin.ts', '../../src/shared/views/card'],
    [
      'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts',
      '../../views/card'
    ]
  ])('names %s', async (reader, path) => {
    const files = { [reader]: `import type { Card } from '${path}'`, [SHARED]: 'export {}' }
    expect(await blockedBy(files)).toBe(`${reader} > ${SHARED}`)
  })

  it.each([
    ['.', 'src/shared/views/item'],
    ['..', 'src/shared/views/list/item']
  ])('follows an import of the index as %s', async (path, reader) => {
    const index = 'src/shared/views/index.ts'
    const files = {
      'src/main/index.ts': `import '../${reader.slice(4)}'`,
      [`${reader}.ts`]: `import type { Card } from '${path}'`,
      [index]: 'export {}'
    }
    expect(await blockedBy(files, index)).toBe(`src/main/index.ts > ${reader}.ts > ${index}`)
  })

  it('follows a workspace package, which only the bundler resolves', async () => {
    const files = {
      'pnpm-workspace.yaml': 'packages: [packages/*]',
      'packages/kit/package.json': JSON.stringify({
        name: '@orca/kit',
        exports: { '.': { 'orca-source': './index.ts' } }
      }),
      'packages/kit/index.ts': "import '../../src/shared/views/card'",
      'src/main/index.ts': "import '@orca/kit'",
      [SHARED]: 'export {}'
    }
    expect(await blockedBy(files)).toBe(`src/main/index.ts > packages/kit/index.ts > ${SHARED}`)
  })

  it('leaves no copy of the installed sources behind, whether their graph is built or not', async () => {
    const temp = join(dir, 'temp')
    mkdirSync(temp)
    vi.stubEnv('TMPDIR', temp)
    const hub = 'src/shared/hub.ts'
    const broken = write({
      'src/main/index.ts': "import '../shared/hub'",
      [hub]: "import './gone'"
    })
    const whole = write({ [hub]: 'export {}' })
    write({ [hub]: 'export const hub = 1' })
    expect((await whoTakes(repo, whole, [hub])).blocked.has(hub)).toBe(true)
    expect(readdirSync(temp)).toEqual([])
    await expect(whoTakes(repo, broken, [hub])).rejects.toThrow('cannot tell what main imports')
    expect(readdirSync(temp)).toEqual([])
  })
})

it('takes only a finished green type check of the same content for an answer', () => {
  write({ [SCREEN_FILE]: '' })
  git('remote', 'add', 'origin', 'https://github.com/acme/app.git')
  const checkOf = (files) => {
    const checked = write({ '.github/workflows/branch-check.yml': 'on: push', ...files })
    git('reset', '-q', '--hard', 'HEAD~1')
    return checked
  }
  const run = (head_sha) => ({ id: 1, name: 'Branch check', head_sha })
  const answer = (head_sha, conclusion) => (path) =>
    path.includes('/jobs')
      ? { jobs: [{ name: 'types', status: conclusion ? 'completed' : 'in_progress', conclusion }] }
      : { workflow_runs: [run(head_sha)] }
  const same = checkOf({})
  expect(() => requireGreenTypes(repo, answer(same, 'success'))).not.toThrow()
  expect(() => requireGreenTypes(repo, answer(same, 'failure'))).toThrow('failure')
  expect(() => requireGreenTypes(repo, answer(same, null))).toThrow('in_progress')
  const other = checkOf({ [SCREEN_FILE]: 'changed' })
  expect(() => requireGreenTypes(repo, answer(other, 'success'))).toThrow('no type check')
  expect(() => requireGreenTypes(repo, () => ({}))).toThrow('no type check')

  const newer = { workflow_runs: Array.from({ length: 100 }, () => run(other)) }
  const secondPage = (path) => (path.endsWith('&page=1') ? newer : answer(same, 'success')(path))
  expect(() => requireGreenTypes(repo, secondPage)).not.toThrow()
})
