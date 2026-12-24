// Skips the slow steps of scripts/build-orca-plus-mac.sh whose sources did not change since the last build
// in this checkout: the phone page (over a minute) and the Swift helpers (half a minute).
//
//   node scripts/orca-plus-reuse-output.mjs mobile-web|mac-helpers
//
// An output is kept only while its sources and its own bytes are the recorded ones; any doubt rebuilds it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { isDirectInvocation } from '../config/scripts/tool-invocation/script-entry-detection.mjs'

const root = resolve(import.meta.dirname, '..')
const STAMPS = 'node_modules/.cache/orca-plus-reuse-output'

/** One hash over every file of `paths` (files or folders), names included; a missing path counts as missing. */
export function hashFiles(base, paths) {
  const hash = createHash('sha256')
  const add = (path) => {
    const stat = lstatSync(join(base, path), { throwIfNoEntry: false })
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

const output = (command, ...args) => execFileSync(command, args, { cwd: root, encoding: 'utf8' })
const run = (...args) =>
  execFileSync(process.execPath, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })
// The build runs on a clean tree, so a commit's tree ids stand for the files.
const trees = (...paths) => output('git', 'rev-parse', ...paths.map((path) => `HEAD:${path}`))

const HELPERS = 'config/scripts/native-build/macos'
const release = (name) => `native/${name}-macos/.build/release`
const steps = {
  'mobile-web': {
    sources: () =>
      [
        process.version,
        process.env.ORCA_SIDEBAR_INPUTS,
        trees(
          'mobile',
          'config',
          'package.json',
          'pnpm-lock.yaml',
          // Read as data, so the bundler does not list them.
          'src/shared/styles',
          'src/shared/bot-mascots',
          'src/shared/mobile-web-bundle',
          'src/shared/remote-runtime/protocol'
        )
      ].join('\n'),
    outputs: ['out/mobile-web', 'out/mobile-web-sourcemaps'],
    async build() {
      const from = '../config/scripts/build/mobile-web-app'
      const { buildMobileWebAppBundle } = await import(`${from}/build-mobile-web-app-bundle.mjs`)
      const { writeMobileWebSourceMaps } = await import(`${from}/mobile-web-source-maps.mjs`)
      const { inputs, outDir, sourceMaps, manifest } = await buildMobileWebAppBundle({
        brotli: true
      })
      await writeMobileWebSourceMaps({ outDir, sourceMaps, manifest, projectDir: root })
      return pageSources(root, inputs)
    }
  },
  'mac-helpers': {
    sources: () =>
      [
        process.version,
        output('swift', '--version'),
        ...['MACOS_SIGN_IDENTITY', 'MACOS_BUNDLE_ID', 'MACOS_DISPLAY_NAME'].map(
          (name) => process.env[`ORCA_COMPUTER_${name}`]
        ),
        trees('native', 'config/scripts/native-build', 'resources/build')
      ].join('\n'),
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
