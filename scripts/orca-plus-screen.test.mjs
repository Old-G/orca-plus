import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { borrowModules } from './orca-plus-overlay-builds.mjs'
import { installOverlay, pruneOverlays, shownCommit } from './orca-plus-overlay-store.mjs'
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
      phone: vi.fn(async () => page())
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

  it('puts the page before back when Orca+ drops the screen shipped with it', async () => {
    commit(PAGE_FILE)
    await ship(place, builds)
    const before = inProfile('phone.json')
    commit(PAGE_FILE, SCREEN_FILE)
    answers.screen = ['blank']
    await expect(ship(place, builds)).rejects.toThrow('dropped this renderer')
    expect(inProfile('phone.json')).toEqual(before)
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

  it('gives every borrowed node_modules back when a later one cannot be borrowed', () => {
    const lent = join(dir, 'lent')
    git('worktree', 'add', '-q', '--detach', lent)
    mkdirSync(join(place.repo, 'node_modules'))
    mkdirSync(join(lent, 'mobile'))
    const folders = ['node_modules', 'mobile/node_modules']
    expect(() => borrowModules(lent, folders)).toThrow('mobile/node_modules')
    expect(existsSync(join(lent, 'node_modules'))).toBe(false)

    mkdirSync(join(place.repo, 'mobile/node_modules'), { recursive: true })
    const giveBack = borrowModules(lent, folders)
    expect(folders.every((folder) => lstatSync(join(lent, folder)).isSymbolicLink())).toBe(true)
    giveBack()
    expect(folders.some((folder) => existsSync(join(lent, folder)))).toBe(false)
    expect(existsSync(join(place.repo, 'mobile/node_modules'))).toBe(true)
  })
})
