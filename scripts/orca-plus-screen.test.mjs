import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { borrowModules, giveBackModules } from './orca-plus-overlay-builds.mjs'
import { installOverlay, pruneOverlays, shownCommit } from './orca-plus-overlay-store.mjs'
import { requireGreenTypes, whoTakes } from './orca-plus-screen-reach.mjs'
import { baseCommit, filesNeedingFullShip, revert, ship } from './orca-plus-screen.mjs'

const MAIN = 'a'.repeat(40)
const SCREEN = 'b'.repeat(40)
let dir

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-screen-')))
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

  it('lets test files and files nothing reads go along with a phone page', () => {
    const riding = [
      'mobile/src/i18n/locales/en.json',
      'mobile/web-entry/web-overrides.json',
      'mobile/packages/audio/README.md',
      'mobile/src/test-support/offline-rpc-client.ts',
      'mobile/src/mobile-web-shell/bridge/test-support/bridge-port-lane.ts',
      'mobile/src/session/bot.test-fixture.ts',
      'src/main/claude/__fixtures__/a.jsonl',
      'src/main/runtime/a.test-support.ts'
    ]
    const native = ['mobile/locales/en.json', 'src/main/test-support.ts', 'resources/fixtures/a']
    expect(filesNeedingFullShip([...riding, ...native])).toEqual(native)
  })

  it('installs a whole build and forgets it once another main is installed', () => {
    const built = join(dir, 'built')
    const root = join(dir, 'overlay')
    mkdirSync(join(built, '.vite'), { recursive: true })
    writeFileSync(join(built, 'index.html'), '')
    const name = installOverlay({
      root,
      target: 'screen',
      built,
      commit: SCREEN,
      mainCommit: MAIN,
      stamp: 1
    })
    expect(existsSync(join(root, name, 'index.html'))).toBe(true)
    expect(existsSync(join(root, name, '.vite'))).toBe(false)
    expect(shownCommit(root, 'screen', MAIN)).toBe(SCREEN)
    expect(shownCommit(root, 'screen', 'c'.repeat(40))).toBeNull()
  })

  it('prunes only older builds of its own target, never the one in use or the one before it', () => {
    const others = ['aaaaaaaaaaaa-1', 'bbbbbbbbbbbb-2', 'cccccccccccc-3', 'notes']
    const phones = [1, 2, 3, 4].map((stamp) => `phone-dddddddddddd-${stamp}`)
    for (const name of [...others, ...phones]) {
      mkdirSync(join(dir, name))
    }
    pruneOverlays(dir, 'screen', 'cccccccccccc-3')
    expect(readdirSync(dir).sort()).toEqual([...others.slice(1), ...phones])
    pruneOverlays(dir, 'phone', phones[1], phones[0])
    expect(readdirSync(dir).sort()).toEqual([...others.slice(1), phones[0], phones[1]])
  })
})

describe('shipping into the running Orca+', () => {
  const SCREEN_FILE = 'src/renderer/src/App.tsx'
  const PAGE_FILE = 'mobile/app/index.tsx'
  let place
  let builds
  let app
  let answers

  const git = (...args) =>
    execFileSync('git', ['-C', place.repo, ...args], { encoding: 'utf8' }).trim()
  const inProfile = (name) => {
    const path = join(place.root, name)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  }
  const manifest = (buildId, pageVersion = 7) =>
    JSON.stringify({
      schemaVersion: 1,
      runtimeProtocolVersion: 3,
      minCompatibleRuntimeProtocolVersion: 2,
      pageVersion,
      buildId
    })

  function put(path, text) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  function commit(...files) {
    for (const file of files) {
      put(join(place.repo, file), String(Math.random()))
    }
    git('add', '.')
    git('commit', '-qm', 'change')
    return git('rev-parse', 'HEAD')
  }
  const page = (buildId = git('rev-parse', 'HEAD'), pageVersion) => {
    put(join(dir, 'page/manifest.json'), manifest(buildId, pageVersion))
    return { dir: join(dir, 'page'), foreign: [] }
  }

  // Follows the pointers as the app does, by the contract in src/main/window/renderer-overlay.
  function followPointers() {
    for (const [pointer, status, target] of [
      ['current.json', 'status.json', 'screen'],
      ['phone.json', 'phone-status.json', 'phone']
    ]) {
      const wanted = inProfile(pointer)
      const text = JSON.stringify(wanted)
      if (text === app.seen[target]) {
        continue
      }
      app.seen[target] = text
      app.asked.push(target)
      let answer = { state: 'built-in', reason: 'none' }
      if (wanted) {
        const { mainCommit: _, ...named } = wanted
        const refusal = answers[target].shift()
        answer = { state: refusal ? 'rejected' : 'active', reason: refusal, ...named }
        if (refusal && target === 'screen') {
          rmSync(join(place.root, pointer))
          app.seen[target] = 'null'
        }
      }
      put(
        join(place.root, status),
        JSON.stringify({ ...answer, mainCommit: place.installed, at: new Date().toISOString() })
      )
    }
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const repo = join(dir, 'repo')
    mkdirSync(repo)
    execFileSync('git', ['init', '-q', repo])
    place = { repo, root: join(dir, 'overlay'), packagedPage: join(dir, 'packaged'), waitMs: 3000 }
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    place.installed = commit('src/main/index.ts')
    put(join(place.packagedPage, 'manifest.json'), manifest('packaged'))
    put(
      join(place.root, 'phone-status.json'),
      JSON.stringify({ state: 'built-in', reason: 'none', mainCommit: place.installed, at: '2026' })
    )
    builds = {
      screen: vi.fn(async () => {
        put(join(dir, 'screen/index.html'), '')
        return { dir: join(dir, 'screen') }
      }),
      phone: vi.fn(async () => page()),
      takers: (...args) => whoTakes(...args),
      types: vi.fn()
    }
    answers = { screen: [], phone: [] }
    app = { seen: { screen: 'null', phone: 'null' }, asked: [] }
    app.timer = setInterval(followPointers, 20)
  })
  afterEach(() => {
    clearInterval(app.timer)
    vi.restoreAllMocks()
  })

  it('ships a phone-page change without touching the desktop renderer', async () => {
    const shippedScreen = commit(SCREEN_FILE)
    await ship(place, builds)
    const screenPointer = inProfile('current.json')
    expect(screenPointer.rendererCommit).toBe(shippedScreen)
    app.asked = []
    builds.screen.mockClear()

    const head = commit(PAGE_FILE)
    await ship(place, builds)
    const pointer = inProfile('phone.json')
    expect(pointer).toEqual({
      dir: expect.stringMatching(new RegExp(`^phone-${head.slice(0, 12)}-\\d+$`)),
      pageCommit: head,
      mainCommit: place.installed
    })
    expect(existsSync(join(place.root, pointer.dir, 'manifest.json'))).toBe(true)
    expect(inProfile('current.json')).toEqual(screenPointer)
    expect(builds.screen).not.toHaveBeenCalled()
    expect(app.asked).toEqual(['phone'])
    expect(baseCommit(place)).toBe(head)
  })

  // Each builds the import graph of two commits.
  describe('a shared file', { timeout: 20_000 }, () => {
    const SHARED = 'src/shared/views/card.ts'
    const write = (files) => {
      for (const [file, text] of Object.entries(files)) {
        put(join(place.repo, file), text)
      }
      git('add', '-A')
      git('commit', '-qm', 'change')
      return git('rev-parse', 'HEAD')
    }
    const install = (files) => {
      place.installed = write(files)
      put(
        join(place.root, 'phone-status.json'),
        JSON.stringify({ state: 'built-in', mainCommit: place.installed, at: '2026' })
      )
    }
    const nothingMoved = () => {
      expect(builds.screen).not.toHaveBeenCalled()
      expect(builds.phone).not.toHaveBeenCalled()
      expect(app.asked).toEqual([])
    }

    it('lets a shared file only screens import through and refuses one main reaches', async () => {
      install({
        'src/main/index.ts': "import { boot } from './boot'\nboot()",
        'src/main/boot.ts': "export { boot } from '../shared/contract'",
        'src/shared/contract.ts': 'export const boot = () => 1',
        [SHARED]: 'export const card = 1',
        [SCREEN_FILE]:
          "import { boot } from '../../shared/contract'\nimport { card } from '../../shared/views/card'\nboot(card)"
      })
      const head = write({ [SHARED]: 'export const card = 2' })
      await ship(place, builds)
      expect(inProfile('current.json').rendererCommit).toBe(head)
      expect(builds.phone).not.toHaveBeenCalled()

      builds.screen.mockClear()
      app.asked = []
      write({ 'src/shared/contract.ts': 'export const boot = () => 2' })
      await expect(ship(place, builds)).rejects.toThrow(
        'src/shared/contract.ts\n    src/main/boot.ts > src/shared/contract.ts'
      )
      nothingMoved()
    })

    it.each([
      ['takes only its types', "import type { Card } from '../shared/views/card'"],
      ['names its types in place', "export type Card = import('../shared/views/card').Card"],
      ['loads it past the bundler', "createRequire(import.meta.url)('../shared/views/card')"],
      ['starts it by URL', "new URL('../shared/views/card.js', import.meta.url)"],
      ['takes it as an asset', "import path from '../shared/views/card.ts?asset'"],
      ['reads its folder', "readdirSync(join(root, 'src', 'shared', 'views'))"],
      ['reads it by name', "readFileSync(join(views, 'card.ts'))"]
    ])('is refused when main %s', async (_, line) => {
      install({
        'src/main/index.ts': line,
        [SHARED]: 'export type Card = { a: 1 }',
        [SCREEN_FILE]: "import type { Card } from '../../shared/views/card'"
      })
      write({ [SHARED]: 'export type Card = { a: 2 }' })
      await expect(ship(place, builds)).rejects.toThrow(`src/main/index.ts > ${SHARED}`)
      nothingMoved()
    })

    it('is refused while the installed main still imports it, whatever HEAD does', async () => {
      install({
        'src/main/index.ts': "import '../shared/hub'",
        'src/shared/hub.ts': "import './views/card'",
        [SHARED]: 'export const card = 1',
        [SCREEN_FILE]: "import '../../shared/views/card'"
      })
      write({ 'src/shared/hub.ts': 'export {}', [SHARED]: 'export const card = 2' })
      await expect(ship(place, builds)).rejects.toThrow(
        `src/main/index.ts > src/shared/hub.ts > ${SHARED}`
      )
      nothingMoved()
    })

    it('is refused when the import graph cannot be built', async () => {
      install({
        'src/main/index.ts': "import './gone'",
        [SHARED]: 'export const card = 1',
        [SCREEN_FILE]: "import '../../shared/views/card'"
      })
      write({ [SHARED]: 'export const card = 2' })
      await expect(ship(place, builds)).rejects.toThrow('cannot tell what main imports')
      nothingMoved()
    })

    it('is refused when no screen is seen to take it', async () => {
      install({ 'src/main/index.ts': '', [SHARED]: 'export const card = 1' })
      write({ [SHARED]: 'export const card = 2' })
      await expect(ship(place, builds)).rejects.toThrow(`${SHARED}\n    no screen imports it`)
      nothingMoved()
    })

    it('goes to every target that takes it, and back again when the change is undone', async () => {
      install({
        'src/main/index.ts': '',
        [SHARED]: 'export const card = 1',
        [SCREEN_FILE]: "import '../../shared/views/card'",
        [PAGE_FILE]: "import '../../src/shared/views/card'"
      })
      for (const text of ['export const card = 2', 'export const card = 1']) {
        const head = write({ [SHARED]: text })
        await ship(place, builds)
        expect(inProfile('current.json').rendererCommit).toBe(head)
        expect(inProfile('phone.json').pageCommit).toBe(head)
      }
    })

    it('stays out of the phone page when it is part of the bridge to the app itself', async () => {
      install({
        'src/main/index.ts': '',
        [SHARED]: 'export const card = 1',
        [PAGE_FILE]: "import '../../src/shared/views/card'",
        'mobile/src/mobile-web-shell/bridge/frame.ts': "import '../../../../src/shared/views/card'"
      })
      write({ [SHARED]: 'export const card = 2' })
      await expect(ship(place, builds)).rejects.toThrow('mobile-web-shell/bridge/frame.ts >')
      nothingMoved()
    })
  })

  it('refuses a renderer file main imports, except the catalogs, which it warns about', async () => {
    const catalog = 'src/renderer/src/i18n/locales/ru.json'
    put(
      join(place.repo, 'src/main/index.ts'),
      "import '../renderer/src/App'\nimport '../renderer/src/i18n/locales/ru.json'"
    )
    put(join(place.repo, SCREEN_FILE), '')
    put(join(place.repo, catalog), '{}')
    git('add', '.')
    git('commit', '-qm', 'base')
    place.installed = git('rev-parse', 'HEAD')
    put(join(place.repo, catalog), '{"a":"b"}')
    git('commit', '-qam', 'words')
    await ship(place, builds)
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('menus and notifications'))
    commit(SCREEN_FILE)
    await expect(ship(place, builds)).rejects.toThrow(`src/main/index.ts > ${SCREEN_FILE}`)
  })

  it('ships a picture of the renderer that no code names', async () => {
    const head = commit('src/renderer/src/assets/logo.png')
    await ship(place, builds)
    expect(inProfile('current.json').rendererCommit).toBe(head)
  })

  it('builds nothing until the types of this very content are green', async () => {
    commit(SCREEN_FILE)
    builds.types.mockImplementation(() => {
      throw new Error('types are red')
    })
    await expect(ship(place, builds)).rejects.toThrow('types are red')
    expect(builds.screen).not.toHaveBeenCalled()
  })

  it('takes only a finished green type check of the same content for an answer', () => {
    const workflow = '.github/workflows/branch-check.yml'
    git('remote', 'add', 'origin', 'https://github.com/acme/app.git')
    const checkOf = (...extra) => {
      const checked = commit(workflow, ...extra)
      git('reset', '-q', '--hard', 'HEAD~1')
      return checked
    }
    const answer = (head_sha, conclusion) => (path) =>
      path.includes('/jobs')
        ? {
            jobs: [{ name: 'types', status: conclusion ? 'completed' : 'in_progress', conclusion }]
          }
        : { workflow_runs: [{ id: 1, name: 'Branch check', head_sha }] }
    const same = checkOf()
    expect(() => requireGreenTypes(place.repo, answer(same, 'success'))).not.toThrow()
    expect(() => requireGreenTypes(place.repo, answer(same, 'failure'))).toThrow('failure')
    expect(() => requireGreenTypes(place.repo, answer(same, null))).toThrow('in_progress')
    const other = checkOf(SCREEN_FILE)
    expect(() => requireGreenTypes(place.repo, answer(other, 'success'))).toThrow('no type check')
    expect(() => requireGreenTypes(place.repo, () => ({}))).toThrow('no type check')
  })

  it('leaves the phone page alone when only the screen changed', async () => {
    commit(SCREEN_FILE)
    await ship(place, builds)
    expect(inProfile('phone.json')).toBeNull()
    expect(builds.phone).not.toHaveBeenCalled()
  })

  it('moves neither pointer when the second build fails', async () => {
    commit(SCREEN_FILE, PAGE_FILE)
    for (const target of ['screen', 'phone']) {
      const broken = { ...builds, [target]: () => Promise.reject(new Error('no build')) }
      await expect(ship(place, broken)).rejects.toThrow('no build')
      expect(inProfile('current.json')).toBeNull()
      expect(inProfile('phone.json')).toBeNull()
    }
  })

  it('rebuilds the phone page for the stylesheet it shares with the screen, and keeps an unchanged one', async () => {
    commit('src/renderer/src/assets/main.css')
    builds.phone.mockImplementation(async () => page('packaged'))
    await ship(place, builds)
    expect(inProfile('current.json')).not.toBeNull()
    expect(builds.phone).toHaveBeenCalled()
    expect(inProfile('phone.json')).toBeNull()
  })

  it('puts the page before back when Orca+ refuses the new one, and leaves the screen alone', async () => {
    commit(PAGE_FILE)
    await ship(place, builds)
    const before = inProfile('phone.json')
    commit(PAGE_FILE, SCREEN_FILE)
    answers.phone = ['grants']
    await expect(ship(place, builds)).rejects.toThrow('refused this phone page: grants')
    expect(inProfile('phone.json')).toEqual(before)
    expect(inProfile('current.json')).toBeNull()
  })

  it('puts the screen and the page before back when Orca+ drops the screen', async () => {
    const files = ['current.json', 'previous.json', 'phone.json', 'phone-previous.json']
    for (let shipped = 0; shipped < 2; shipped += 1) {
      commit(PAGE_FILE, SCREEN_FILE)
      await ship(place, builds)
    }
    const before = files.map(inProfile)
    expect(before).not.toContain(null)
    commit(PAGE_FILE, SCREEN_FILE)
    answers.screen = ['blank']
    await expect(ship(place, builds)).rejects.toThrow(
      /dropped this renderer: blank; the screen before is back; the phone page before is back$/
    )
    expect(files.map(inProfile)).toEqual(before)
    expect(before.every(({ dir: folder }) => existsSync(join(place.root, folder)))).toBe(true)
  })

  it('says so when Orca+ refuses the screen before as well', async () => {
    commit(SCREEN_FILE)
    await ship(place, builds)
    commit(SCREEN_FILE)
    answers.screen = ['blank', 'slow']
    await expect(ship(place, builds)).rejects.toThrow(
      'the screen before was refused too (slow), the packaged one is in use'
    )
  })

  it('keeps what a revert goes back to when the new page cannot be copied', async () => {
    for (let shipped = 0; shipped < 2; shipped += 1) {
      commit(PAGE_FILE)
      await ship(place, builds)
    }
    const files = ['phone.json', 'phone-previous.json']
    const before = files.map(inProfile)
    commit(PAGE_FILE)
    vi.spyOn(Date, 'now').mockReturnValue('no/such')
    await expect(ship(place, builds)).rejects.toThrow('ENOENT')
    expect(files.map(inProfile)).toEqual(before)
  })

  it('says at once that the packaged screen is back when Orca+ drops the first one', async () => {
    commit(SCREEN_FILE)
    answers.screen = ['blank']
    await expect(ship(place, builds)).rejects.toThrow(/the screen before is back$/)
    expect(inProfile('current.json')).toBeNull()
    expect(inProfile('previous.json')).toBeNull()
  })

  it('reverts to the build shown before, then to the packaged one', async () => {
    commit(PAGE_FILE, SCREEN_FILE)
    await ship(place, builds)
    const first = { screen: inProfile('current.json'), phone: inProfile('phone.json') }
    commit(PAGE_FILE, SCREEN_FILE)
    await ship(place, builds)

    await revert(place, ['phone'])
    expect(inProfile('phone.json')).toEqual(first.phone)
    expect(inProfile('current.json')).not.toEqual(first.screen)
    await revert(place, ['screen', 'phone'])
    expect(inProfile('current.json')).toEqual(first.screen)
    expect(inProfile('phone.json')).toBeNull()
    await revert(place, ['screen', 'phone'])
    expect(inProfile('current.json')).toBeNull()
  })

  it('never reverts to a page that was itself taken back', async () => {
    commit(PAGE_FILE)
    await ship(place, builds)
    const good = inProfile('phone.json')
    commit(PAGE_FILE)
    await ship(place, builds)
    await revert(place, ['phone'])
    commit(PAGE_FILE)
    await ship(place, builds)
    await revert(place, ['phone'])
    expect(inProfile('phone.json')).toEqual(good)
  })

  it.each([
    [
      'another protocol',
      () => builds.phone.mockImplementation(async () => page('new', 8)),
      'pageVersion 8'
    ],
    [
      'a file only the phone app has',
      () => builds.phone.mockImplementation(async () => ({ ...page(), foreign: [PAGE_FILE] })),
      'only with a new app'
    ],
    ['the bridge', () => commit('mobile/src/mobile-web-shell/bridge/verbs.ts'), 'bridge/verbs.ts'],
    ['a native file', () => commit('mobile/app.json'), 'mobile/app.json'],
    [
      'a main without phone pages',
      () => rmSync(join(place.root, 'phone-status.json')),
      'one full ship'
    ]
  ])('refuses %s before anything is written', async (_, change, reason) => {
    commit(PAGE_FILE)
    change()
    await expect(ship(place, builds)).rejects.toThrow(reason)
    expect(readdirSync(place.root).filter((name) => name !== 'phone-status.json')).toEqual([])
  })

  it("leaves someone's own link to the main checkout in place", () => {
    const lent = join(dir, 'lent')
    git('worktree', 'add', '-q', '--detach', lent)
    mkdirSync(join(place.repo, 'node_modules'))
    symlinkSync(join(place.repo, 'node_modules'), join(lent, 'node_modules'))
    borrowModules(lent, ['node_modules'])
    giveBackModules()
    expect(existsSync(join(lent, 'node_modules'))).toBe(true)
  })

  it('gives the borrowed node_modules back when it is killed', async () => {
    const lent = join(dir, 'lent')
    git('worktree', 'add', '-q', '--detach', lent)
    mkdirSync(join(place.repo, 'node_modules'))
    const code = `
      const builds = await import(${JSON.stringify(new URL('./orca-plus-overlay-builds.mjs', import.meta.url).href)})
      builds.giveBackModulesWhenKilled()
      builds.borrowModules(${JSON.stringify(lent)}, ['node_modules'])
      setInterval(() => {}, 1000)
      console.log('borrowed')`
    const run = spawn(process.execPath, ['--input-type=module', '-e', code])
    await once(run.stdout, 'data')
    expect(existsSync(join(lent, 'node_modules'))).toBe(true)
    run.kill('SIGTERM')
    expect(await once(run, 'exit')).toEqual([143, null])
    expect(existsSync(join(lent, 'node_modules'))).toBe(false)
  })

  it('gives every borrowed node_modules back when a later one cannot be borrowed', () => {
    const lent = join(dir, 'lent')
    git('worktree', 'add', '-q', '--detach', lent)
    mkdirSync(join(place.repo, 'node_modules'))
    mkdirSync(join(lent, 'mobile'))
    const folders = ['node_modules', 'mobile/node_modules']
    expect(() => borrowModules(lent, folders)).toThrow('mobile/node_modules')
    expect(existsSync(join(lent, 'node_modules'))).toBe(false)

    mkdirSync(join(place.repo, 'mobile/node_modules'), { recursive: true })
    borrowModules(lent, folders)
    expect(folders.every((folder) => lstatSync(join(lent, folder)).isSymbolicLink())).toBe(true)
    giveBackModules()
    expect(folders.some((folder) => existsSync(join(lent, folder)))).toBe(false)
    expect(existsSync(join(place.repo, 'mobile/node_modules'))).toBe(true)
  })
})
