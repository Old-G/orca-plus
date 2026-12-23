// Puts a screen change into the running Orca+ without a restart: builds only the renderer of HEAD,
// drops it into the profile, and the app reloads its windows onto it (src/main/window/renderer-overlay).
//
//   node scripts/orca-plus-screen.mjs            ship HEAD's renderer
//   node scripts/orca-plus-screen.mjs --base     print the commit a screen change must start from
//   node scripts/orca-plus-screen.mjs --revert   back to the renderer packaged with the app
//
// HEAD may differ from the installed build only inside src/renderer; anything else needs
// scripts/orca-plus-ship.sh. The next full ship refuses to go without the commit shipped here.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDirectInvocation } from '../config/scripts/tool-invocation/script-entry-detection.mjs'

const INSTALLED = '/Applications/Orca Plus.app/Contents/Resources/orca-local-build.json'
const OVERLAY_ROOT = join(homedir(), 'Library/Application Support/orca-plus/renderer-overlay')
const SHIP_LOCK = join(homedir(), '.orca-plus-ship.lock')
// The app waits up to 20 s for a typing pause and gives a new renderer 60 s to draw.
const APP_ANSWER_MS = 95_000
const KEPT_BUILDS = 2

// Nothing here reaches the packaged app. Skills (.md) and the sweep and rollback scripts do, see electron-builder.config.cjs.
const NOT_PACKAGED = [
  /^docs\//,
  /^tests\//,
  /^\.github\//,
  /^scripts\/.*\.test\./,
  /^scripts\/(build-)?orca-plus-(?!worktree-sweep|rollback-copies)/,
  /^[^/]+\.md$/,
  /\.test\.[cm]?[jt]sx?$/
]

/** Changed files the renderer alone cannot carry. */
export function filesNeedingFullShip(changed) {
  return changed.filter(
    (file) => !file.startsWith('src/renderer/') && !NOT_PACKAGED.some((rule) => rule.test(file))
  )
}

/** The screen commit on top of `installed`, or null when the packaged renderer is the one in use. */
export function overlayCommit(root, installed) {
  try {
    const pointer = JSON.parse(readFileSync(join(root, 'current.json'), 'utf8'))
    return pointer.mainCommit === installed ? pointer.rendererCommit : null
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function writeAtomically(path, value) {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

/** The pointer moves last, so the app never sees half a renderer. */
export function installOverlay({ root, built, rendererCommit, mainCommit, stamp }) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const name = `${rendererCommit.slice(0, 12)}-${stamp}`
  const staging = join(root, `.staging-${name}`)
  cpSync(built, staging, { recursive: true, filter: (source) => !source.endsWith('/.vite') })
  renameSync(staging, join(root, name))
  writeAtomically(join(root, 'current.json'), { dir: name, rendererCommit, mainCommit })
  return name
}

/** Keeps the build in use and the one before it: a window that has not reloaded yet still reads it. */
export function pruneOverlays(root, current) {
  const builds = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[0-9a-f]{12}-\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => name !== current)
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
  for (const name of builds.slice(KEPT_BUILDS - 1)) {
    rmSync(join(root, name), { recursive: true, force: true })
  }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const contains = (commit) =>
  spawnSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { stdio: 'ignore' }).status ===
  0

class Stopped extends Error {}

// Thrown, not process.exit: the borrowed node_modules link must go back first.
function stop(message) {
  throw new Stopped(message)
}

async function appAnswer(accept) {
  const until = Date.now() + APP_ANSWER_MS
  while (Date.now() < until) {
    try {
      const status = JSON.parse(readFileSync(join(OVERLAY_ROOT, 'status.json'), 'utf8'))
      if (accept(status)) {
        return status
      }
    } catch {
      // Not written yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return null
}

/** Dependencies come from the main checkout; valid only while both lock the same ones. */
function borrowModules() {
  if (lstatSync('node_modules', { throwIfNoEntry: false })) {
    return () => {}
  }
  const donor = join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), '..')
  const donorHead = execFileSync('git', ['-C', donor, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  const inputs = ['package.json', 'pnpm-lock.yaml', 'config/patches', 'src/packages']
  if (git('diff', '--name-only', donorHead.trim(), 'HEAD', '--', ...inputs)) {
    stop(`the dependencies in ${donor} are not this commit's; use scripts/orca-plus-ship.sh`)
  }
  symlinkSync(join(donor, 'node_modules'), 'node_modules')
  return () => unlinkSync('node_modules')
}

function buildRenderer() {
  rmSync('out/renderer', { recursive: true, force: true })
  const giveBack = borrowModules()
  try {
    const build = spawnSync(
      process.execPath,
      [
        'config/scripts/desktop-build/execution/run-electron-vite-build.mjs',
        '--config',
        'config/electron-vite-target.config.cts',
        '--ignoreConfigWarning'
      ],
      { stdio: 'inherit', env: { ...process.env, ORCA_ELECTRON_VITE_TARGET: 'renderer' } }
    )
    if (build.status !== 0) {
      stop('the renderer did not build; nothing changed')
    }
  } finally {
    giveBack()
  }
}

async function revert() {
  const since = new Date().toISOString()
  if (!existsSync(join(OVERLAY_ROOT, 'current.json'))) {
    console.log('orca-plus-screen: the packaged renderer is already in use')
    return
  }
  rmSync(join(OVERLAY_ROOT, 'current.json'))
  const answer = await appAnswer((status) => status.state === 'built-in' && status.at >= since)
  console.log(
    answer
      ? 'orca-plus-screen: back on the packaged renderer'
      : 'orca-plus-screen: the packaged renderer opens at the next start (the app did not answer)'
  )
}

async function ship(installed, base) {
  const started = Date.now()
  const head = git('rev-parse', 'HEAD')
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    stop('commit the change first; the build is named after its commit')
  }
  for (const commit of new Set([installed, base])) {
    if (!contains(commit)) {
      stop(
        `HEAD lacks ${commit}, which Orca+ runs now. Start from it: git rebase --onto ${base} <old base>`
      )
    }
  }
  const changed = git('diff', '--name-only', '--no-renames', installed, 'HEAD')
  const foreign = filesNeedingFullShip(changed.split('\n').filter(Boolean))
  if (foreign.length > 0) {
    stop(
      `not only the screen changed, use scripts/orca-plus-ship.sh:\n  ${foreign.slice(0, 20).join('\n  ')}`
    )
  }
  buildRenderer()
  // The build read the working tree for a while; an edit meanwhile would go out under this commit's name.
  if (
    git('rev-parse', 'HEAD') !== head ||
    git('status', '--porcelain', '--untracked-files=normal')
  ) {
    stop('the checkout changed during the build; nothing changed in Orca+, run it again')
  }
  const builtIn = Math.round((Date.now() - started) / 1000)
  const since = new Date().toISOString()
  const name = installOverlay({
    root: OVERLAY_ROOT,
    built: 'out/renderer',
    rendererCommit: head,
    mainCommit: installed,
    stamp: Date.now()
  })
  const answer = await appAnswer(
    (status) => status.rendererCommit === head && status.at >= since && status.state !== 'built-in'
  )
  const seconds = Math.round((Date.now() - started) / 1000)
  if (answer?.state === 'active') {
    pruneOverlays(OVERLAY_ROOT, name)
    console.log(
      `orca-plus-screen: OK, ${head.slice(0, 11)} is on screen in ${seconds} s (build ${builtIn} s)`
    )
    return
  }
  if (answer) {
    stop(`Orca+ dropped this renderer and went back to the packaged one: ${answer.reason}`)
  }
  stop(
    'Orca+ did not answer. The change is in place and opens at the next window load; --revert removes it'
  )
}

async function main() {
  const [mode = 'ship', ...rest] = process.argv.slice(2)
  if (rest.length > 0 || !['ship', '--base', '--revert'].includes(mode)) {
    stop('expected no option, --base or --revert')
  }
  // The full ship holds the same lock: neither may change what is installed under the other.
  if (mode !== '--base' && process.env.ORCA_PLUS_SCREEN_LOCKED !== '1') {
    const locked = spawnSync(
      '/usr/bin/lockf',
      [
        '-k',
        '-t',
        '0',
        SHIP_LOCK,
        process.execPath,
        import.meta.filename,
        ...process.argv.slice(2)
      ],
      { stdio: 'inherit', env: { ...process.env, ORCA_PLUS_SCREEN_LOCKED: '1' } }
    )
    if (locked.status === 75) {
      stop('another ship is running; try again when it ends')
    }
    process.exit(locked.status ?? 1)
  }
  process.chdir(git('rev-parse', '--show-toplevel'))
  const installed = JSON.parse(readFileSync(INSTALLED, 'utf8')).commit
  const base = overlayCommit(OVERLAY_ROOT, installed) ?? installed
  if (mode === '--base') {
    console.log(base)
  } else if (mode === '--revert') {
    await revert()
  } else {
    await ship(installed, base)
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  await main().catch((error) => {
    if (!(error instanceof Stopped)) {
      throw error
    }
    console.error(`orca-plus-screen: ${error.message}`)
    process.exitCode = 1
  })
}
