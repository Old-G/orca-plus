// Puts a screen or phone page change into the running Orca+ without a restart: builds only what changed in
// HEAD, drops it into the profile, and the app reloads its windows onto it or hands phones the new page
// (src/main/window/renderer-overlay).
//
//   node scripts/orca-plus-screen.mjs            ship HEAD's screen, phone page or both, by its changed files
//   node scripts/orca-plus-screen.mjs --base     print the commit such a change must start from
//   node scripts/orca-plus-screen.mjs --revert [screen|phone|both]
//                                                back to the build shown before, else to the packaged one
//
// HEAD may differ from the installed build only inside src/renderer, the phone page's part of mobile/ and the
// files of src/shared that nothing but those two takes (orca-plus-screen-reach.mjs); anything else needs
// scripts/orca-plus-ship.sh. HEAD's types must be green in GitHub.
// The next full ship refuses to go without the commits shipped here.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDirectInvocation } from '../config/scripts/tool-invocation/script-entry-detection.mjs'
import {
  borrowModules,
  buildPhonePage,
  buildScreen,
  gitIn,
  giveBackModules,
  giveBackModulesWhenKilled,
  stop,
  Stopped
} from './orca-plus-overlay-builds.mjs'
import {
  appAnswer,
  installOverlay,
  previousPointer,
  pruneOverlays,
  readPointer,
  readPrevious,
  shownCommit,
  shownPointer,
  TARGETS,
  writePointer,
  writePrevious
} from './orca-plus-overlay-store.mjs'
import { requireGreenTypes, TEST_FILES, whoTakes } from './orca-plus-screen-reach.mjs'

const RESOURCES = '/Applications/Orca Plus.app/Contents/Resources'
const OVERLAY_ROOT = join(homedir(), 'Library/Application Support/orca-plus/renderer-overlay')
const SHIP_LOCK = join(homedir(), '.orca-plus-ship.lock')

// Nothing here reaches the packaged app. Skills (.md) and the sweep and rollback scripts do, see electron-builder.config.cjs.
const NOT_PACKAGED = [
  /^docs\//,
  /^tests\//,
  /^\.github\//,
  /^scripts\/.*\.test\./,
  /^scripts\/(build-)?orca-plus-(?!worktree-sweep|rollback-copies)/,
  /^[^/]+\.md$/,
  /^mobile\/(.*\.md$|rpc-foundation\/)/,
  // Read by a test alone.
  /^mobile\/web-entry\/web-overrides\.json$/,
  // English is in the code itself: neither the page nor the app reads the catalog translators start from.
  /^mobile\/src\/i18n\/locales\/en\.json$/,
  ...TEST_FILES
]

const PHONE_BRIDGE = 'mobile/src/mobile-web-shell/bridge/'
const PHONE_PAGE = ['mobile/app/', 'mobile/src/', 'mobile/web-entry/', 'mobile/assets/']
// Of the renderer the page reads these two, see hq-plus-styles-plugin.mjs.
// Main takes only the words of its menus and notifications from here, see main-locale-subset.ts.
const CATALOG = /^src\/renderer\/src\/i18n\/locales\/[^/]+\.json$/
const READ_BY_PHONE_PAGE = /^src\/renderer\/src\/assets\/(main\.css|.*geist.*\.woff2)$/i

const packaged = (file) => !NOT_PACKAGED.some((rule) => rule.test(file))
const onScreen = (file) => packaged(file) && file.startsWith('src/renderer/')
const mayBeOnPhonePage = (file) =>
  packaged(file) &&
  !file.startsWith(PHONE_BRIDGE) &&
  PHONE_PAGE.some((folder) => file.startsWith(folder))

/** Changed files neither the renderer nor the phone page can carry. Of these `whoTakes` may let src/shared through. */
export function filesNeedingFullShip(changed) {
  return changed.filter((file) => packaged(file) && !onScreen(file) && !mayBeOnPhonePage(file))
}

const list = (files) => files.slice(0, 20).join('\n  ')
const say = (message) => console.log(`orca-plus-screen: ${message}`)
const isAncestor = (repo, commit, of) =>
  spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, of], { stdio: 'ignore' })
    .status === 0

function changedFiles(repo, from) {
  return gitIn(repo, 'diff', '--name-only', '--no-renames', from, 'HEAD')
    .split('\n')
    .filter(Boolean)
}

/** The commit with everything Orca+ shows now: the installed one, the shipped screen or the shipped page. */
export function baseCommit({ repo, root, installed }) {
  const shown = Object.keys(TARGETS).map((target) => shownCommit(root, target, installed))
  const commits = [...new Set(shown.filter(Boolean))]
  if (commits.length < 2) {
    return commits[0] ?? installed
  }
  const newest = commits.find((commit) => commits.every((other) => isAncestor(repo, other, commit)))
  return (
    newest ??
    stop(`the screen and the phone page come from ${commits.join(' and ')}; merge them first`)
  )
}

const clean = (repo) => !gitIn(repo, 'status', '--porcelain', '--untracked-files=normal')

/** A main without phone pages, or one that is not running, writes no status of its own commit. */
function requirePhonePages({ root, installed }) {
  let status
  try {
    status = JSON.parse(readFileSync(join(root, TARGETS.phone.status), 'utf8'))
  } catch {
    // Said below.
  }
  if (status?.mainCommit !== installed) {
    stop(
      'the running Orca+ cannot take a phone page yet: one full ship (scripts/orca-plus-ship.sh) first; nothing changed'
    )
  }
}

// buildId leaves the host's language catalogs out.
const pageVersion = ({ buildId, catalogs = [] }) => JSON.stringify([buildId, catalogs])
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))

function requireSameProtocol(built, packagedPage) {
  for (const key of [
    'schemaVersion',
    'runtimeProtocolVersion',
    'minCompatibleRuntimeProtocolVersion',
    'pageVersion'
  ]) {
    if (built[key] !== packagedPage[key]) {
      stop(
        `the phone page has ${key} ${built[key]}, Orca+ has ${packagedPage[key]}; use scripts/orca-plus-ship.sh, nothing changed`
      )
    }
  }
}

/** Puts `pointer` (text or null) in place and waits for the app to follow it. */
async function pointBack({ root, installed, waitMs }, target, text) {
  const since = new Date().toISOString()
  const wanted = JSON.parse(text ?? 'null')
  const commitKey = TARGETS[target].commit
  writePointer(root, target, text)
  return appAnswer(
    root,
    target,
    since,
    (status) =>
      wanted?.mainCommit === installed
        ? status[commitKey] === wanted[commitKey] && (!status.dir || status.dir === wanted.dir)
        : status.state === 'built-in',
    waitMs
  )
}

const NAMES = { screen: 'screen', phone: 'phone page' }

/** Moves `target` to a new build and waits for the app's word. `putBack` undoes it and says how that went. */
async function moveTo(place, target, commit, built, accept) {
  const { root, installed, waitMs } = place
  const before = readPointer(root, target)
  const previousBefore = readPrevious(root, target)
  const shown = shownPointer(root, target, installed)
  const since = new Date().toISOString()
  writePrevious(root, target, shown && `${JSON.stringify(shown)}\n`)
  let dir
  try {
    dir = installOverlay({
      root,
      target,
      built,
      commit,
      mainCommit: installed,
      stamp: Date.now()
    })
  } catch (error) {
    writePrevious(root, target, previousBefore)
    throw error
  }
  const answer = await appAnswer(root, target, since, (status) => accept(status, dir), waitMs)
  return {
    answer,
    prune: () => pruneOverlays(root, target, dir, shown?.dir),
    putBack: async () => {
      writePrevious(root, target, previousBefore)
      // The app takes a refused renderer's pointer away itself and has nothing more to say.
      if (before === null && readPointer(root, target) === null) {
        return `the ${NAMES[target]} before is back`
      }
      const back = await pointBack(place, target, before)
      if (back?.state === 'rejected') {
        return `the ${NAMES[target]} before was refused too (${back.reason}), the packaged one is in use`
      }
      return `the ${NAMES[target]} before is back${back ? '' : ' in the profile, Orca+ has not confirmed it'}`
    }
  }
}

async function shipPhonePage(place, commit, built) {
  const move = await moveTo(
    place,
    'phone',
    commit,
    built,
    (status, dir) => status.dir === dir || status.reason === 'other-main'
  )
  if (move.answer?.state !== 'active') {
    const back = await move.putBack()
    stop(
      `${move.answer ? `Orca+ refused this phone page: ${move.answer.reason}` : 'Orca+ did not answer about this phone page'}; ${back}`
    )
  }
  return move
}

async function shipScreen(place, commit, built, newPage) {
  const move = await moveTo(
    place,
    'screen',
    commit,
    built,
    (status) => status.rendererCommit === commit && status.state !== 'built-in'
  )
  if (!move.answer) {
    stop(
      'Orca+ did not answer. The change is in place and opens at the next window load; --revert removes it'
    )
  }
  if (move.answer.state !== 'active') {
    const back = [await move.putBack()]
    if (newPage) {
      back.push(await newPage.putBack())
    }
    stop(`Orca+ dropped this renderer: ${move.answer.reason}; ${back.join('; ')}`)
  }
  return move
}

async function takersInCheckout(repo, installed, files) {
  borrowModules(repo, ['node_modules'])
  try {
    return await whoTakes(repo, installed, files)
  } finally {
    giveBackModules()
  }
}

const STEPS = {
  screen: buildScreen,
  phone: buildPhonePage,
  takers: takersInCheckout,
  types: requireGreenTypes
}

/** `place`: the checkout, the profile folder, the installed commit and its packaged page. */
export async function ship(place, builds = STEPS) {
  const { repo, root, installed, packagedPage } = place
  const started = Date.now()
  const head = gitIn(repo, 'rev-parse', 'HEAD')
  if (!clean(repo)) {
    stop('commit the change first; the build is named after its commit')
  }
  const shown = {
    screen: shownCommit(root, 'screen', installed),
    phone: shownCommit(root, 'phone', installed)
  }
  for (const commit of new Set([installed, shown.screen, shown.phone].filter(Boolean))) {
    if (!isAncestor(repo, commit, 'HEAD')) {
      stop(
        `HEAD lacks ${commit}, which Orca+ runs now. Start from it: git rebase --onto ${baseCommit(place)} <old base>`
      )
    }
  }
  const changed = changedFiles(repo, installed)
  const shared = (file) => packaged(file) && file.startsWith('src/shared/')
  const foreign = filesNeedingFullShip(changed).filter((file) => !shared(file))
  if (foreign.length > 0) {
    const bridge = foreign.some((file) => file.startsWith('mobile/'))
    stop(
      `not only the screen and the phone page changed, use scripts/orca-plus-ship.sh${
        bridge
          ? ' (of mobile/, the bridge and the app itself reach a phone only with a new app)'
          : ''
      }:\n  ${list(foreign)}`
    )
  }
  // From what each target shows now, so a phone change on top of a shipped screen reloads no window.
  const unshown = {
    screen: changedFiles(repo, shown.screen ?? installed),
    phone: changedFiles(repo, shown.phone ?? installed)
  }
  const ofMain = [...new Set([...changed, ...unshown.screen, ...unshown.phone])].filter(
    (file) => shared(file) || (onScreen(file) && !CATALOG.test(file))
  )
  const takers =
    ofMain.length > 0
      ? await builds.takers(repo, installed, ofMain)
      : { blocked: new Map(), screen: new Set(), phone: new Set() }
  const blocked = changed.filter((file) => takers.blocked.has(file))
  if (blocked.length > 0) {
    stop(
      `more than the screens takes these, use scripts/orca-plus-ship.sh; nothing changed:\n  ${list(
        blocked.map((file) => `${file}\n    ${takers.blocked.get(file)}`)
      )}`
    )
  }
  const screen = unshown.screen.some((file) => onScreen(file) || takers.screen.has(file))
  const phone = unshown.phone.some(
    (file) =>
      mayBeOnPhonePage(file) ||
      READ_BY_PHONE_PAGE.test(file) ||
      (shared(file) && takers.phone.has(file))
  )
  if (!screen && !phone) {
    say('nothing to ship: Orca+ already shows this screen and this phone page')
    return
  }
  if (phone) {
    requirePhonePages(place)
  }
  builds.types(repo)
  if (changed.some((file) => CATALOG.test(file))) {
    say(
      'the words of the Mac menus and notifications change only with scripts/orca-plus-ship.sh; the screen gets them now'
    )
  }
  // A shared file only the app itself takes would be in no page; the bundler does not list styles and pictures.
  const phoneOnly = (file) => /\.tsx?$/.test(file) && shared(file) && !takers.screen.has(file)
  const page =
    phone &&
    (await builds.phone(
      repo,
      changed.filter((file) => mayBeOnPhonePage(file) || phoneOnly(file))
    ))
  if (page && page.foreign.length > 0) {
    stop(
      `the phone page does not contain these, they reach a phone only with a new app; nothing changed:\n  ${list(page.foreign)}`
    )
  }
  const renderer = screen && (await builds.screen(repo))
  // The builds read the working tree for a while; an edit meanwhile would go out under this commit's name.
  if (gitIn(repo, 'rev-parse', 'HEAD') !== head || !clean(repo)) {
    stop('the checkout changed during the build; nothing changed in Orca+, run it again')
  }
  let newPage = false
  if (page) {
    const manifest = readManifest(page.dir)
    requireSameProtocol(manifest, readManifest(packagedPage))
    const { dir } = shownPointer(root, 'phone', installed) ?? {}
    newPage =
      pageVersion(manifest) !== pageVersion(readManifest(dir ? join(root, dir) : packagedPage))
  }
  const builtIn = Math.round((Date.now() - started) / 1000)
  const done = (what) =>
    say(
      `OK, ${head.slice(0, 11)} ${what} in ${Math.round((Date.now() - started) / 1000)} s (build ${builtIn} s)`
    )
  // The phone first: its answer takes a second, and a refusal leaves the windows alone.
  const pageMove = newPage ? await shipPhonePage(place, head, page.dir) : null
  if (pageMove) {
    done('is the phone page; an open phone takes it at its next entry')
  } else if (page) {
    say('the phone page came out the same as the one in use')
  }
  if (renderer) {
    const screenMove = await shipScreen(place, head, renderer.dir, pageMove)
    done('is on screen')
    screenMove.prune()
  }
  // Last: a refused screen takes the page back, and its folders must still be there.
  pageMove?.prune()
}

export async function revert(place, targets) {
  const { root, installed } = place
  for (const target of targets) {
    const what = target === 'screen' ? 'renderer' : 'phone page'
    let shown
    try {
      shown = shownPointer(root, target, installed)
    } catch {
      // An unreadable pointer shows nothing either.
    }
    if (!shown) {
      writePointer(root, target, null)
      say(`the packaged ${what} is already in use`)
      continue
    }
    const previous = previousPointer(root, target, installed)
    writePrevious(root, target, null)
    let answer = await pointBack(place, target, previous && `${JSON.stringify(previous)}\n`)
    let now = previous
      ? `the ${what} of ${previous[TARGETS[target].commit].slice(0, 11)}`
      : `the packaged ${what}`
    if (answer?.state === 'rejected') {
      now = `the packaged ${what}; the one before was refused: ${answer.reason}`
      // The app drops a bad renderer's pointer itself.
      answer = target === 'screen' ? answer : await pointBack(place, target, null)
    }
    say(answer ? `back on ${now}` : `${now} comes at the next start (the app did not answer)`)
  }
}

async function main() {
  const [mode = 'ship', target, ...rest] = process.argv.slice(2)
  const targets = { screen: ['screen'], phone: ['phone'], both: ['screen', 'phone'] }[
    target ?? 'both'
  ]
  if (
    rest.length > 0 ||
    !['ship', '--base', '--revert'].includes(mode) ||
    (target !== undefined && mode !== '--revert') ||
    !targets
  ) {
    stop('expected no option, --base or --revert [screen|phone|both]')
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
  const place = {
    repo: gitIn('.', 'rev-parse', '--show-toplevel'),
    root: OVERLAY_ROOT,
    installed: JSON.parse(readFileSync(join(RESOURCES, 'orca-local-build.json'), 'utf8')).commit,
    packagedPage: join(RESOURCES, 'app.asar.unpacked/out/mobile-web')
  }
  giveBackModulesWhenKilled()
  if (mode === '--base') {
    console.log(baseCommit(place))
  } else if (mode === '--revert') {
    await revert(place, targets)
  } else {
    await ship(place)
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
