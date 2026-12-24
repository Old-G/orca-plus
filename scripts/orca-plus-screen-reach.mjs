// Who takes a file of src/shared: a screen, the phone page, or something only a full ship can replace.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { stop } from './orca-plus-overlay-builds.mjs'

export const TEST_FILES = [
  /^(src|mobile)\/(.*\/)?(__fixtures__|fixtures|test-fixtures|test-support)\//,
  /\.test(-support|-fixtures?)?\.[cm]?[jt]sx?$/
]
const PHONE_BRIDGE = 'mobile/src/mobile-web-shell/bridge/'
const PHONE_PAGE = /^mobile\/(app|src|web-entry)\/|^config\/scripts\/build\/mobile-web-app\//
const SHARED_WORKER =
  'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts'
const BUILD =
  /^(config|native|cloud\/packages)\/|^scripts\/build-|^(electron\.vite\.config\.ts|package\.json)$/
// Checks and the phone page's own build: nothing of them is in the packaged main.
const NOT_BUILD =
  /^config\/scripts\/(static-analysis|performance|preflight|diagnostics|ci|workflow|localization|test-runtime|mobile-web|mobile-web-app|build\/mobile-web-app)\//

const isTest = (file) => TEST_FILES.some((rule) => rule.test(file))
const isCode = (file) => /\.[cm]?[jt]sx?$/.test(file)
const inRenderer = (file) => file.startsWith('src/renderer/')
const inShared = (file) => file.startsWith('src/shared/')
// Every source and not the list of entries: a new worker cannot be forgotten.
const isMain = (file) =>
  file === SHARED_WORKER ||
  (file.startsWith('src/') && isCode(file) && !inRenderer(file) && !inShared(file))
const isBuild = (file) => BUILD.test(file) && !NOT_BUILD.test(file)

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.json']
const SUFFIXES = ['', ...EXTENSIONS, '.css', '/index.ts', '/index.tsx', '/index.js']

// A quoted path is an edge whoever reads it: import, import type, require, new URL, ?asset, fs.
const PATHS =
  /['"`]((?:\.{1,2}\/|@\/|@renderer\/|[^'"`\n]*\bsrc\/(?:shared|renderer)\/)[^'"`\n]*|[\w.@/-]+\.\w{2,5})['"`]/g
const JOINED = /['"]src['"]((?:\s*,\s*['"][\w.@-]+['"])+)/g

/** The parser sees every import; the expressions see what is no import. */
function pathsIn(text, ts) {
  const imported = ts.preProcessFile(text, true, true).importedFiles.map((file) => file.fileName)
  const quoted = [...text.matchAll(PATHS)].map((match) => match[1])
  const found = [...imported.filter((path) => /^(\.|@\/|@renderer\/)/.test(path)), ...quoted].map(
    (path) => path.replace(/\?.*$/, '')
  )
  for (const [, rest] of text.matchAll(JOINED)) {
    found.push(['src', ...[...rest.matchAll(/['"]([^'"]+)['"]/g)].map((part) => part[1])].join('/'))
  }
  return [...new Set(found)]
}

const git = (repo, args, options) =>
  execFileSync('git', ['-C', repo, ...args], { maxBuffer: 2 ** 31 - 1, ...options })

/** File -> blob of everything in `commit`. */
function treeOf(repo, commit) {
  const tree = new Map()
  for (const line of git(repo, ['ls-tree', '-r', '-z', commit]).toString().split('\0')) {
    const [, blob, file] = /^\d+ blob (\w+)\t(.*)$/s.exec(line) ?? []
    if (file) {
      tree.set(file, blob)
    }
  }
  return tree
}

/** Reads the paths named in `blobs` into `known`, so the second commit costs only what differs. */
async function readPaths(repo, blobs, known) {
  // Here and not above: the checkout may have no node_modules until they are borrowed.
  const { default: ts } = await import('typescript-api')
  const wanted = [...new Set(blobs)].filter((blob) => !known.has(blob))
  const out = git(repo, ['cat-file', '--batch'], { input: wanted.join('\n') })
  let at = 0
  for (const blob of wanted) {
    const end = out.indexOf(10, at)
    const size = Number(out.toString('latin1', at, end).split(' ')[2])
    if (!Number.isInteger(size)) {
      throw new Error(`git has no ${blob}`)
    }
    known.set(blob, pathsIn(out.toString('utf8', end + 1, end + 1 + size), ts))
    at = end + 1 + size + 1
  }
}

function namedFiles(tree) {
  const byName = new Map()
  const byFolder = new Map()
  const add = (map, key, file) => map.set(key, [...(map.get(key) ?? []), file])
  for (const file of tree.keys()) {
    if (inShared(file) && !isTest(file)) {
      add(byName, posix.basename(file), file)
      // src/shared itself is no answer: a name that broad says nothing.
      for (let dir = posix.dirname(file); dir !== 'src/shared'; dir = posix.dirname(dir)) {
        add(byFolder, dir, file)
      }
    }
  }
  return (from, path) => {
    const alias = /^@(renderer)?\//.exec(path)?.[0]
    if (!path.startsWith('.') && !alias && !/\bsrc\/(shared|renderer)\//.test(path)) {
      // The end of a path joined to a folder nobody here can tell.
      return [path, path.replace(/js(x?)$/, 'ts$1')].flatMap((end) =>
        (byName.get(posix.basename(end)) ?? []).filter((file) => file.endsWith(`/${end}`))
      )
    }
    const base = path.startsWith('.')
      ? posix.join(posix.dirname(from), path)
      : alias
        ? posix.join(
            from.startsWith('mobile/') ? 'mobile/src' : 'src/renderer/src',
            path.slice(alias.length)
          )
        : posix.normalize(path.slice(path.search(/\bsrc\/(shared|renderer)\//)))
    const open = base.search(/\$\{|\*/)
    if (open !== -1) {
      const start = base.slice(0, open)
      const files = byFolder.get(posix.dirname(`${start}x`)) ?? []
      return files.filter((file) => file.startsWith(start))
    }
    const stem = base.replace(/\.([cm]?)jsx?$/, '')
    const hit = [
      ...SUFFIXES.map((suffix) => base + suffix),
      ...(stem === base ? [] : ['.ts', '.tsx', '.mts', '.cts'].map((suffix) => stem + suffix))
    ].find((file) => tree.has(file))
    return hit ? [hit] : (byFolder.get(base.replace(/\/$/, '')) ?? [])
  }
}

/** Every file reached from `roots`, with the one it was reached from. */
function walk(edges, roots) {
  const from = new Map(roots.map((file) => [file, null]))
  const queue = [...roots]
  for (const file of queue) {
    for (const next of edges(file)) {
      if (!from.has(next)) {
        from.set(next, file)
        queue.push(next)
      }
    }
  }
  return from
}

function chain(from, file) {
  const steps = []
  for (let step = file; step; step = from.get(step)) {
    steps.unshift(step)
  }
  return steps.join(' > ')
}

async function bundledImports(root, roots) {
  const { collectImportGraph } =
    await import('../config/scripts/static-analysis/process-boundaries/main-blocking-import-graph.mjs')
  return collectImportGraph(root, roots)
}

// What the bundler reads besides code: package manifests, its paths, catalogs.
const isBundled = (file) =>
  (isCode(file) && !inRenderer(file) && !file.startsWith('mobile/')) ||
  /(^|\/)(package|tsconfig)\.json$|^src\/.*\.json$|^pnpm-workspace\.yaml$/.test(file)

/** The sources of main at `commit` in a folder of their own, for esbuild: it reads no git. */
async function inSnapshot(repo, commit, files, build) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-screen-reach-')))
  const remove = () => rmSync(dir, { recursive: true, force: true })
  process.once('exit', remove)
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, '.index') }
    git(repo, ['read-tree', commit], { env })
    git(repo, ['-c', 'checkout.workers=4', 'checkout-index', '-z', '--stdin', `--prefix=${dir}/`], {
      env,
      input: files.join('\0')
    })
    return await build(dir)
  } finally {
    process.off('exit', remove)
    remove()
  }
}

/** `blocked`: file -> why it needs a full ship. `screen` and `phone`: the files each of them takes. */
async function takersOf(repo, installed, files) {
  const head = git(repo, ['rev-parse', 'HEAD']).toString().trim()
  // Main itself is the same in both: only a changed shared file can have dropped an import it still runs.
  const commits = files.some(inShared) ? [...new Set([head, installed])] : [head]
  const known = new Map()
  const takers = { blocked: new Map(), screen: new Set(), phone: new Set() }
  for (const commit of commits) {
    const tree = treeOf(repo, commit)
    const readers = [...tree.keys()].filter(
      (file) => /\.([cm]?[jt]sx?|css|html)$/.test(file) && !isTest(file)
    )
    await readPaths(
      repo,
      readers.map((file) => tree.get(file)),
      known
    )
    const resolve = namedFiles(tree)
    const seen = new Map()
    const edges = (file) => {
      if (!seen.has(file)) {
        const paths = (known.get(tree.get(file)) ?? []).flatMap((path) => resolve(file, path))
        // A build config names the renderer to build it, and tests to run them: neither goes into main.
        const packaged = (path) => !inRenderer(path) && !path.startsWith('tests/')
        seen.set(file, isBuild(file) ? paths.filter(packaged) : paths)
      }
      return seen.get(file)
    }
    const roots = (test) => readers.filter(test)
    const sources = roots((file) => isMain(file) && !file.endsWith('.d.ts'))
    if (sources.length === 0) {
      throw new Error('no sources of main found')
    }
    const mainRoots = roots(
      (file) => isMain(file) || isBuild(file) || file.startsWith(PHONE_BRIDGE)
    )
    const named = walk(edges, mainRoots)
    const bundled =
      commit !== head
        ? await inSnapshot(
            repo,
            commit,
            [...tree.keys()].filter((file) => isBundled(file) || named.has(file)),
            (dir) => bundledImports(dir, sources)
          )
        : await bundledImports(repo, sources)
    const main = walk((file) => [...edges(file), ...(bundled.get(file) ?? [])], mainRoots)
    const screen = walk(edges, roots(inRenderer))
    const phone = walk(
      edges,
      roots((file) => PHONE_PAGE.test(file) && !file.startsWith(PHONE_BRIDGE))
    )
    for (const file of files) {
      if (main.has(file) && !takers.blocked.has(file)) {
        takers.blocked.set(file, chain(main, file))
      }
      for (const [target, reached] of Object.entries({ screen, phone })) {
        if (reached.has(file)) {
          takers[target].add(file)
        }
      }
    }
  }
  for (const file of files) {
    if (
      inShared(file) &&
      !takers.blocked.has(file) &&
      !takers.screen.has(file) &&
      !takers.phone.has(file)
    ) {
      takers.blocked.set(file, 'no screen imports it')
    }
  }
  return takers
}

export const whoTakes = (...args) =>
  takersOf(...args).catch((error) =>
    stop(`cannot tell what main imports, use scripts/orca-plus-ship.sh: ${error.message}`)
  )

const CHECK = '.github/workflows/branch-check.yml'
// A day has about two pages of checks.
const RUN_PAGES = 10

function askGitHub(path) {
  try {
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 2 ** 28 }))
  } catch (error) {
    return stop(`cannot ask GitHub about the type check, nothing changed: ${error.message}`)
  }
}

/** The types of HEAD must be green in GitHub: this Mac does not check them, and a screen that asks main
 * for what it lacks is exactly what they catch. */
export function requireGreenTypes(repo, ask = askGitHub) {
  const slug = /github\.com[/:](.+?)(\.git)?$/.exec(
    git(repo, ['remote', 'get-url', 'origin']).toString().trim()
  )?.[1]
  const sameContent = ({ name, head_sha: sha }) => {
    if (name !== 'Branch check') {
      return false
    }
    try {
      const differs = git(repo, ['diff', '--name-only', 'HEAD', sha, '--'], {
        stdio: ['ignore', 'pipe', 'ignore']
      })
      return ['', CHECK].includes(differs.toString().trim())
    } catch {
      // A check of a commit this clone never had.
      return false
    }
  }
  const states = []
  for (let page = 1; page <= RUN_PAGES && !states.includes('success'); page++) {
    const { workflow_runs: runs = [] } = ask(
      `repos/${slug}/actions/workflows/${posix.basename(CHECK)}/runs?event=push&per_page=100&page=${page}`
    )
    for (const { id } of runs.filter(sameContent)) {
      const { jobs = [] } = ask(`repos/${slug}/actions/runs/${id}/jobs`)
      const types = jobs.find((job) => job.name === 'types')
      states.push(types?.conclusion ?? types?.status ?? 'unknown')
    }
    if (runs.length < 100) {
      break
    }
  }
  if (!states.includes('success')) {
    stop(
      states.length > 0
        ? `the type check of HEAD in GitHub is ${states[0]}, not success; nothing changed`
        : 'GitHub has no type check of HEAD: run ci-check on this commit and wait for its job "types"; nothing changed'
    )
  }
}
