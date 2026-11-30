import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecretPutPrompt } from '../../shared/secret-put'
import {
  createSecretPutService,
  findRegistryProject,
  registryProjects,
  type SecretPutAsk,
  type SecretPutDeps
} from './secret-put-service'

const FAKE = 'fake-not-a-secret-456'

describe('secret-put-service', () => {
  let root: string
  let hq: string
  let project: string
  let asked: Omit<SecretPutPrompt, 'requestId'>[]

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'secret-put-'))
    hq = join(root, 'hq')
    project = join(root, 'app-a')
    await mkdir(hq)
    await mkdir(project)
    await writeFile(
      join(hq, 'registry.yaml'),
      [
        'projects:',
        `  - slug: app-a`,
        `    name: App A`,
        `    path: ${project}`,
        `  - slug: remote-b`,
        `    path: /srv/b`,
        `    host: server1`,
        `  - slug: broken`
      ].join('\n')
    )
    asked = []
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  function service(answer: SecretPutAsk, overrides: Partial<SecretPutDeps> = {}) {
    return createSecretPutService({
      hqPath: () => hq,
      projectOfCaller: async () => 'app-a',
      askerOf: async () => 'app-a/w-chat',
      ask: async (prompt) => {
        asked.push(prompt)
        return answer
      },
      ...overrides
    })
  }

  it('reads the registry: slug, name, case; skips entries without a path', () => {
    const projects = registryProjects(
      `projects:\n  - slug: App-A\n    name: Nice\n    path: /a\n  - slug: x\n`
    )
    expect(projects).toEqual([{ slug: 'App-A', name: 'Nice', path: '/a', host: null }])
    expect(findRegistryProject(projects, 'app-a')?.slug).toBe('App-A')
    expect(findRegistryProject(projects, 'nice')?.slug).toBe('App-A')
    expect(findRegistryProject(projects, 'zzz')).toBeNull()
    expect(registryProjects('')).toEqual([])
  })

  it('writes the value and returns no value', async () => {
    const result = await service({ kind: 'value', value: FAKE }).put({ name: 'API_KEY' })
    const envPath = join(project, '.env')
    expect(result).toEqual({
      status: 'written',
      name: 'API_KEY',
      project: 'app-a',
      envPath,
      replaced: false
    })
    expect(JSON.stringify(result)).not.toContain(FAKE)
    expect(await readFile(envPath, 'utf8')).toBe(`API_KEY=${FAKE}\n`)
    expect((await stat(envPath)).mode & 0o777).toBe(0o600)
    expect(asked).toEqual([
      { name: 'API_KEY', project: 'app-a', envPath, replaces: false, askedBy: 'app-a/w-chat' }
    ])
  })

  it('shows «replaces» when the name is already there', async () => {
    await writeFile(join(project, '.env'), 'API_KEY=old\n')
    const result = await service({ kind: 'value', value: FAKE }).put({
      name: 'API_KEY',
      project: 'App A'
    })
    expect(asked[0]?.replaces).toBe(true)
    expect(result.replaced).toBe(true)
  })

  it.each(['cancelled', 'timeout'] as const)('%s writes nothing', async (kind) => {
    const result = await service({ kind }).put({ name: 'API_KEY' })
    expect(result).toEqual({ status: kind, name: 'API_KEY', project: 'app-a' })
    await expect(stat(join(project, '.env'))).rejects.toThrow()
  })

  it('refuses a bad value without quoting it and writes nothing', async () => {
    const error = await service({ kind: 'value', value: `${FAKE}\nX=1` })
      .put({ name: 'API_KEY' })
      .then(
        () => new Error('put did not refuse'),
        (caught: unknown) => caught as Error
      )
    expect(error.message).toMatch(/line break/)
    expect(error.message).not.toContain(FAKE)
    await expect(stat(join(project, '.env'))).rejects.toThrow()
  })

  it('refuses before asking: bad name, no HQ, no project, unknown project, remote host', async () => {
    const ask = vi.fn()
    const put = (
      input: { name: string; project?: string },
      overrides: Partial<SecretPutDeps> = {}
    ) => service({ kind: 'cancelled' }, { ask, ...overrides }).put(input)
    await expect(put({ name: '1BAD' })).rejects.toThrow(/not an env name/)
    await expect(put({ name: 'A=B' })).rejects.toThrow(/not an env name/)
    await expect(put({ name: 'K' }, { hqPath: () => null })).rejects.toThrow(/No HQ folder/)
    await expect(put({ name: 'K' }, { projectOfCaller: async () => null })).rejects.toThrow(
      /--project/
    )
    await expect(put({ name: 'K', project: 'zzz' })).rejects.toThrow(/no project "zzz"/)
    await expect(put({ name: 'K', project: 'remote-b' })).rejects.toThrow(/server1/)
    expect(ask).not.toHaveBeenCalled()
  })

  it('a failing asker lookup still asks, with no «asked by»', async () => {
    await service({ kind: 'cancelled' }, { askerOf: () => Promise.reject(new Error('x')) }).put({
      name: 'K'
    })
    expect(asked[0]?.askedBy).toBeNull()
  })
})
