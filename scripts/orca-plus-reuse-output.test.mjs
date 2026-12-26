import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { knownSources, reuseOrBuild, shadowsOf } from './orca-plus-reuse-output.mjs'

const root = resolve(import.meta.dirname, '..')

let base
let sources

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'orca-reuse-'))
  mkdirSync(join(base, 'out'))
  writeFileSync(join(base, 'read.ts'), 'one')
  sources = 'commit-1'
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

const step = () =>
  reuseOrBuild({
    base,
    stamp: join(base, 'cache', 'step.json'),
    sources: () => sources,
    outputs: ['out'],
    build() {
      writeFileSync(join(base, 'out', 'page.js'), 'page')
      return ['read.ts']
    }
  })

it('an output is kept only while its sources, its inputs and its own bytes are unchanged', async () => {
  expect(await step()).toBe('built')
  expect(await step()).toBe('reused')
  sources = 'commit-2'
  expect(await step()).toBe('built')
  writeFileSync(join(base, 'read.ts'), 'two')
  expect(await step()).toBe('built')
  writeFileSync(join(base, 'out', 'page.js'), 'from another commit')
  expect(await step()).toBe('built')
  writeFileSync(join(base, 'out', 'left-over.js'), '')
  expect(await step()).toBe('built')
  rmSync(join(base, 'read.ts'))
  expect(await step()).toBe('built')
})

it('a build that failed is not taken for a finished one', async () => {
  await step()
  sources = 'commit-2'
  const failing = reuseOrBuild({
    base,
    stamp: join(base, 'cache', 'step.json'),
    sources: () => sources,
    outputs: ['out'],
    build() {
      throw new Error('no build')
    }
  })
  await expect(failing).rejects.toThrow('no build')
  sources = 'commit-1'
  expect(await step()).toBe('built')
})

// The recorder patches Node's own modules, and these tests may run on Bun.
const inNode = (script) =>
  JSON.parse(
    execFileSync('node', ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8' })
  )
const recorder = JSON.stringify(new URL('./orca-plus-reuse-output.mjs', import.meta.url).href)

it('what a build reads as data is among its inputs, and only a change of that rebuilds it', async () => {
  mkdirSync(join(base, 'views/deep'), { recursive: true })
  for (const file of ['views/a.css', 'views/b.css', 'views/deep/c.css', 'stranger.css']) {
    writeFileSync(join(base, file), 'one')
  }
  const at = (path) => JSON.stringify(join(base, path))
  const reads = inNode(`
    import { readFile, readdir } from 'node:fs/promises'
    import { readFileSync } from 'node:fs'
    import { recordReads } from ${recorder}
    const { reads } = await recordReads(${JSON.stringify(base)}, async () => {
      await readdir(${at('views')})
      await Promise.all([readFile(${at('views/a.css')}), readFile(${at('read.ts')})])
      readFileSync(${at('views/deep/c.css')})
    })
    readFileSync(${at('stranger.css')})
    console.log(JSON.stringify(reads))`)
  expect(reads.toSorted()).toEqual(['read.ts', 'views/', 'views/a.css', 'views/deep/c.css'])

  const build = () =>
    reuseOrBuild({
      base,
      stamp: join(base, 'cache', 'step.json'),
      sources: () => sources,
      outputs: ['out'],
      build: () => reads
    })
  await build()
  for (const file of ['views/a.css', 'views/deep/c.css', 'views/new.css']) {
    writeFileSync(join(base, file), 'two')
    expect([file, await build()]).toEqual([file, 'built'])
    expect([file, await build()]).toEqual([file, 'reused'])
  }
  for (const file of ['views/b.css', 'stranger.css']) {
    writeFileSync(join(base, file), 'two')
    expect([file, await build()]).toEqual([file, 'reused'])
  }
})

it('the stylesheets of the phone page are seen while its own scripts read them', () => {
  const from = './config/scripts/build/mobile-web-app'
  const reads = inNode(`
    import { recordReads } from ${recorder}
    const { readHqPlusStyles } = await import('${from}/hq-plus-styles-plugin.mjs')
    const { readMobileWebScrollbarStyle } = await import('${from}/mobile-web-app-page-styles.mjs')
    const { readPageVersion, readProtocolWindow } = await import('${from}/mobile-web-bundle-manifest.mjs')
    const { reads } = await recordReads('.', () => Promise.all([
      readHqPlusStyles(), readMobileWebScrollbarStyle('.'), readPageVersion(), readProtocolWindow()
    ]))
    console.log(JSON.stringify(reads))`)
  expect(reads).toEqual(
    expect.arrayContaining([
      'src/renderer/src/assets/main.css',
      'src/shared/hq-plus-views/',
      'src/shared/hq-plus-views/hq-plus-phone.css',
      'src/shared/hq-plus-views/hq-plus-progress.css',
      'src/shared/hq-plus-views/hq-plus.css',
      'src/shared/mobile-web-bundle/manifest-contract.ts',
      'src/shared/remote-runtime/protocol/protocol-version.ts',
      'src/shared/styles/scrollbar-sleek.css'
    ])
  )
})

it('a file that would be imported instead of a bundled one counts as an input', () => {
  const extensions = ['.web.ts', '.ts', '.js']
  expect(shadowsOf('src/a.ts', extensions)).toEqual(['src/a.web.ts'])
  expect(shadowsOf('src/a/index.web.ts', extensions)).toEqual([
    'src/a.web.ts',
    'src/a.ts',
    'src/a.js'
  ])
  expect(shadowsOf('src/a.png', extensions)).toEqual([])
})

it.skipIf(process.platform === 'win32')(
  'what is known before a build changes with each of its files and switches, and with nothing else',
  () => {
    const git = (...args) => execFileSync('git', ['-C', base, ...args])
    const commit = (...files) => {
      for (const file of files) {
        mkdirSync(dirname(join(base, file)), { recursive: true })
        appendFileSync(join(base, file), 'x')
      }
      git('add', '-A')
      git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'change')
    }
    writeFileSync(join(base, 'swift'), '#!/bin/sh\necho swift 1\n', { mode: 0o755 })
    vi.stubEnv('PATH', `${base}:${process.env.PATH}`)
    git('init', '-q')
    commit(
      'package.json',
      'pnpm-lock.yaml',
      'tsconfig.json',
      'mobile/src/i18n/locales/fr.json',
      'config/scripts/native-build/a.mjs',
      'native/a.swift',
      'resources/build/icon.icns',
      'scripts/orca-plus-reuse-output.mjs'
    )
    const known = knownSources(base)
    const changedBy = (change) => {
      const before = Object.entries(known).map(([name, key]) => [name, key()])
      change()
      return before.filter(([name, key]) => known[name]() !== key).map(([name]) => name)
    }
    expect(changedBy(() => commit('package.json'))).toEqual(['mobile-web', 'mac-helpers'])
    expect(changedBy(() => commit('scripts/orca-plus-reuse-output.mjs'))).toEqual([
      'mobile-web',
      'mac-helpers'
    ])
    expect(changedBy(() => commit('tsconfig.json'))).toEqual(['mobile-web'])
    expect(changedBy(() => commit('mobile/src/i18n/locales/fr.json'))).toEqual(['mobile-web'])
    expect(changedBy(() => vi.stubEnv('ORCA_REACT_COMPILER', '0'))).toEqual(['mobile-web'])
    expect(changedBy(() => vi.stubEnv('ORCA_MAC_RELEASE', '1'))).toEqual(['mac-helpers'])
    expect(changedBy(() => vi.stubEnv('CSC_NAME', 'Other'))).toEqual(['mac-helpers'])
    expect(changedBy(() => commit('src/main/index.ts', 'docs/a.md'))).toEqual([])
  }
)
