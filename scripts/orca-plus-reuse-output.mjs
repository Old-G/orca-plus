// Skips the slow steps of scripts/build-orca-plus-mac.sh whose sources did not change since the last build
// in this checkout: the phone page (over a minute) and the Swift helpers (half a minute).
//
//   node scripts/orca-plus-reuse-output.mjs mobile-web|mac-helpers
//
// An output is kept only while its sources and its own bytes are the recorded ones; any doubt rebuilds it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDirectInvocation } from '../config/scripts/tool-invocation/script-entry-detection.mjs'

const root = resolve(import.meta.dirname, '..')
const SELF = 'scripts/orca-plus-reuse-output.mjs'
const STAMPS = 'node_modules/.cache/orca-plus-reuse-output'

/** One hash over every file of `paths` (files or folders), names included; a missing path counts as missing,
 * and `folder/` stands for the names in it alone. */
export function hashFiles(base, paths) {
  const hash = createHash('sha256')
  const add = (path) => {
    const stat = lstatSync(join(base, path), { throwIfNoEntry: false })
    if (path.endsWith('/')) {
      const names = stat ? readdirSync(join(base, path)).sort() : ['missing']
      hash.update(`\0${path}\0${names.join('\0')}\0`)
      return
    }
    if (stat?.isDirectory()) {
      for (const name of readdirSync(join(base, path)).sort()) {
        add(join(path, name))
      }
      return
    }
    hash.update(`\0${path}\0${stat ? stat.mode : 'missing'}\0`)
    if (stat?.isFile()) {
      hash.update(readFileSync(join(base, path)))
    }
  }
  paths.toSorted().forEach(add)
  return hash.digest('hex')
}

/**
 * Runs `build` unless the recorded result still stands. `sources` identifies everything known up front;
 * `build` may return more files it read, compared next time.
 */
export async function reuseOrBuild({ base, stamp, sources, outputs, build }) {
  const before = sources()
  try {
    const last = JSON.parse(readFileSync(stamp, 'utf8'))
    if (
      last.sources === before &&
      last.inputsHash === hashFiles(base, last.inputs) &&
      last.outputsHash === hashFiles(base, outputs)
    ) {
      return 'reused'
    }
  } catch {
    // No usable record: build.
  }
  rmSync(stamp, { force: true })
  const inputs = (await build()) ?? []
  mkdirSync(join(stamp, '..'), { recursive: true })
  const record = {
    sources: before,
    inputs,
    inputsHash: hashFiles(base, inputs),
    outputsHash: hashFiles(base, outputs)
  }
  writeFileSync(stamp, JSON.stringify(record))
  return 'built'
}

/** The repo's own files among the phone page's `inputs`; packages are pinned by the lockfile. */
export function pageSources(base, inputs) {
  // Relative to mobile/, some behind a plugin's `name:`.
  return inputs
    .map((path) => relative(base, resolve(base, 'mobile', path.replace(/^[a-z-]{2,}:/, ''))))
    .filter((path) => path.startsWith('src/') || path.startsWith('mobile/'))
    .filter((path) => !path.includes('node_modules/'))
}

const READERS = ['readFile', 'readFileSync', 'copyFile', 'copyFileSync', 'createReadStream']
const LISTERS = ['readdir', 'readdirSync']

/** Runs `work` and names every file of `base` it read by itself, and as `folder/` every folder it listed.
 * What the bundler or another program reads is not seen here; `config` is identified by its git tree. */
export async function recordReads(base, work) {
  // A script may name the checkout by either path when a link leads to it.
  const homes = [realpathSync(base), resolve(base)]
  const reads = new Set()
  const note = (path, suffix = '') => {
    if (typeof path !== 'string' && !(path instanceof URL)) {
      return
    }
    const full = path instanceof URL ? fileURLToPath(path) : resolve(path)
    const file = homes
      .map((home) => relative(home, full).split('\\').join('/'))
      .find((inside) => !isAbsolute(inside) && !/^\.\.(\/|$)/.test(inside))
    if (file !== undefined && !/^(out|config)(\/|$)|(^|\/)node_modules(\/|$)/.test(file)) {
      reads.add((file || '.') + suffix)
    }
  }
  const undo = []
  const watch = (api, name, onCall) => {
    const original = api[name]
    api[name] = function (...args) {
      onCall(...args)
      return original.apply(this, args)
    }
    undo.push(() => (api[name] = original))
  }
  for (const api of [fs, fs.promises]) {
    READERS.filter((name) => name in api).forEach((name) => watch(api, name, (path) => note(path)))
    LISTERS.filter((name) => name in api).forEach((name) =>
      watch(api, name, (path, options) => note(path, options?.recursive ? '' : '/'))
    )
  }
  // The build imports these by name.
  syncBuiltinESMExports()
  try {
    return { result: await work(), reads: [...reads] }
  } finally {
    undo.forEach((restore) => restore())
    syncBuiltinESMExports()
  }
}

/** Files that are not there but would be imported instead of `path` once added. */
export function shadowsOf(path, extensions) {
  const own = extensions.find((extension) => path.endsWith(extension))
  if (!own) {
    return []
  }
  const stem = path.slice(0, -own.length)
  return [
    ...extensions.slice(0, extensions.indexOf(own)).map((extension) => stem + extension),
    ...(stem.endsWith('/index') ? extensions.map((extension) => dirname(stem) + extension) : [])
  ]
}

const run = (...args) =>
  execFileSync(process.execPath, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })
const envOf = (...names) => names.map((name) => `${name}=${process.env[name]}`)

const HELPERS = 'config/scripts/native-build/macos'
const release = (name) => `native/${name}-macos/.build/release`

/** The key's part known before a build; whatever else the phone page reads, its build reports. */
export function knownSources(base) {
  const output = (command, ...args) => execFileSync(command, args, { cwd: base, encoding: 'utf8' })
  // The build runs on a clean tree, so a commit's tree ids stand for the files.
  const trees = (...paths) => output('git', 'rev-parse', ...paths.map((path) => `HEAD:${path}`))
  return {
    'mobile-web': () =>
      [
        process.version,
        ...envOf('ORCA_SIDEBAR_INPUTS', 'ORCA_REACT_COMPILER'),
        trees('mobile', 'config', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json', SELF)
      ].join('\n'),
    'mac-helpers': () =>
      [
        process.version,
        output('swift', '--version'),
        ...envOf(
          'ORCA_COMPUTER_MACOS_SIGN_IDENTITY',
          'ORCA_COMPUTER_MACOS_BUNDLE_ID',
          'ORCA_COMPUTER_MACOS_DISPLAY_NAME',
          'ORCA_MAC_RELEASE',
          'CSC_NAME'
        ),
        // package.json: the menu bar helper carries the app's version; this script names the bundle ids.
        trees('native', 'config/scripts/native-build', 'resources/build', 'package.json', SELF)
      ].join('\n')
  }
}

const sources = knownSources(root)
const steps = {
  'mobile-web': {
    sources: sources['mobile-web'],
    outputs: ['out/mobile-web', 'out/mobile-web-sourcemaps'],
    async build() {
      const from = '../config/scripts/build/mobile-web-app'
      const { buildMobileWebAppBundle, mobileWebAppBuildOptions } = await import(
        `${from}/build-mobile-web-app-bundle.mjs`
      )
      const { writeMobileWebSourceMaps } = await import(`${from}/mobile-web-source-maps.mjs`)
      const { result, reads } = await recordReads(root, () =>
        buildMobileWebAppBundle({ brotli: true })
      )
      const { inputs, outDir, sourceMaps, manifest } = result
      await writeMobileWebSourceMaps({ outDir, sourceMaps, manifest, projectDir: root })
      const bundled = pageSources(root, inputs)
      const { resolveExtensions } = mobileWebAppBuildOptions([])
      const shadows = bundled
        .filter((path) => path.startsWith('src/'))
        .flatMap((path) => shadowsOf(path, resolveExtensions))
      return [...new Set([...bundled, ...reads, ...shadows])]
    }
  },
  'mac-helpers': {
    sources: sources['mac-helpers'],
    outputs: [
      `${release('computer-use')}/Orca Computer Use.app`,
      `${release('menu-bar')}/Orca Menu Bar.app`,
      `${release('keyboard-layout')}/orca-keyboard-layout`,
      `${release('process-footprint')}/orca-process-footprint`,
      `${release('socket-owner')}/orca-socket-owner`,
      `${release('notification-status')}/orca-notification-status`
    ],
    build() {
      run(`${HELPERS}/build-computer-macos.mjs`)
      run(`${HELPERS}/build-keyboard-layout-macos.mjs`)
      run(`${HELPERS}/build-process-footprint-macos.mjs`)
      run(`${HELPERS}/build-menu-bar-macos.mjs`, '--bundle-id', 'com.oldg.orca-plus.menu-bar')
      run(`${HELPERS}/build-socket-owner-macos.mjs`)
      // The helper answers notification-permission checks for the app's own bundle id.
      run(`${HELPERS}/build-notification-status-macos.mjs`, '--bundle-id', 'com.oldg.orca-plus')
    }
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const name = process.argv[2]
  const step = steps[name]
  if (!step) {
    throw new Error(`expected ${Object.keys(steps).join(' or ')}`)
  }
  const started = Date.now()
  const done = await reuseOrBuild({
    ...step,
    base: root,
    stamp: join(root, STAMPS, `${name}.json`)
  })
  console.log(`[orca-plus-reuse-output] ${name}: ${done} in ${Date.now() - started} ms`)
}
