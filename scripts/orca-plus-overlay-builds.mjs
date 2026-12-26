// Builds of a checkout that scripts/orca-plus-screen.mjs can put into the running Orca+.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pageSources, recordReads } from './orca-plus-reuse-output.mjs'

export class Stopped extends Error {}

// Thrown, not process.exit: the borrowed node_modules links must go back first.
export function stop(message) {
  throw new Stopped(message)
}

export const gitIn = (repo, ...args) =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()

const DEPENDENCIES = {
  node_modules: ['package.json', 'pnpm-lock.yaml', 'config/patches', 'src/packages'],
  'mobile/node_modules': [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'patches',
    'packages'
  ].map((path) => `mobile/${path}`)
}

const borrowed = []

export function giveBackModules() {
  borrowed.splice(0).forEach((link) => unlinkSync(link))
}

/** A signal skips every `finally`, and the links would stay. */
export function giveBackModulesWhenKilled() {
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143]
  ]) {
    process.on(signal, () => {
      giveBackModules()
      process.exit(code)
    })
  }
}

/** Dependencies come from the main checkout; valid only while both lock the same ones. */
export function borrowModules(repo, folders) {
  const donor = join(gitIn(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'), '..')
  try {
    for (const folder of folders) {
      const link = join(repo, folder)
      const there = lstatSync(link, { throwIfNoEntry: false })
      // Someone's own link to the main checkout stays, but its dependencies must be this commit's too.
      const linked = there?.isSymbolicLink() && readlinkSync(link) === join(donor, folder)
      if (there && !linked) {
        continue
      }
      const donorHead = gitIn(donor, 'rev-parse', 'HEAD')
      if (
        !existsSync(join(donor, folder)) ||
        gitIn(repo, 'diff', '--name-only', donorHead, 'HEAD', '--', ...DEPENDENCIES[folder])
      ) {
        stop(`${folder} in ${donor} is missing or not this commit's; use scripts/orca-plus-ship.sh`)
      }
      if (!linked) {
        symlinkSync(join(donor, folder), link)
        borrowed.push(link)
      }
    }
  } catch (error) {
    giveBackModules()
    throw error
  }
}

function runNode(cwd, what, ...args) {
  const env = { ...process.env, ORCA_ELECTRON_VITE_TARGET: 'renderer' }
  if (spawnSync(process.execPath, args, { cwd, stdio: 'inherit', env }).status !== 0) {
    stop(`${what} did not build; nothing changed`)
  }
}

export async function buildScreen(repo) {
  const dir = join(repo, 'out/renderer')
  rmSync(dir, { recursive: true, force: true })
  borrowModules(repo, ['node_modules'])
  try {
    runNode(
      repo,
      'the renderer',
      'config/scripts/desktop-build/execution/run-electron-vite-build.mjs',
      '--config',
      'config/electron-vite-target.config.cts',
      '--ignoreConfigWarning'
    )
  } finally {
    giveBackModules()
  }
  return { dir }
}

/** `foreign`: files of `changed` that run on a phone but not in this page, so shipping it would not carry them. */
export async function buildPhonePage(repo, changed) {
  const dir = join(repo, 'out/mobile-web')
  const scripts = 'config/scripts/build/mobile-web-app'
  rmSync(dir, { recursive: true, force: true })
  borrowModules(repo, ['node_modules', 'mobile/node_modules'])
  try {
    // Generated sources git does not have; pnpm's postinstall makes them in a checkout of its own.
    for (const name of [
      'terminal-webview-engine',
      'katex-page-style',
      'terminal-document-script',
      'compressed-locale-catalogs'
    ]) {
      runNode(join(repo, 'mobile'), 'the phone page', `scripts/build-${name}.mjs`)
    }
    const load = (path) => import(pathToFileURL(resolve(repo, path)).href)
    const { buildMobileWebAppBundle } = await load(`${scripts}/build-mobile-web-app-bundle.mjs`)
    const { transform } = createRequire(join(repo, 'package.json'))('esbuild')
    const { result, reads } = await recordReads(repo, () =>
      buildMobileWebAppBundle({ brotli: true })
    ).catch((error) => stop(`the phone page did not build; nothing changed: ${error.message}`))
    runNode(repo, 'the phone page', `${scripts}/verify-mobile-web-app-bundle.mjs`)
    // Of mobile/ only what is bundled: the build also reads app.json, which a phone takes with a new app.
    const data = reads.filter((path) => path.startsWith('src/'))
    const sources = new Set([...pageSources(repo, result.inputs), ...data])
    const foreign = []
    for (const file of changed) {
      const path = join(repo, file)
      if (sources.has(file) || !existsSync(path)) {
        continue
      }
      // A file of types alone is in no bundle and changes nothing on a phone.
      const typesOnly =
        /\.tsx?$/.test(file) &&
        !(
          await transform(readFileSync(path, 'utf8'), { loader: extname(file).slice(1) })
        ).code.trim()
      if (!typesOnly) {
        foreign.push(file)
      }
    }
    return { dir, foreign }
  } finally {
    giveBackModules()
  }
}
