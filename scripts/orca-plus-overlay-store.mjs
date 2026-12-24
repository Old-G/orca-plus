// The profile folder Orca+ reads a shipped screen and phone page from. Its side of the contract is
// src/main/window/renderer-overlay: a build folder per version and one pointer per target.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

const KEPT_BUILDS = 2

export const TARGETS = {
  screen: {
    pointer: 'current.json',
    previous: 'previous.json',
    status: 'status.json',
    commit: 'rendererCommit',
    prefix: '',
    // The app waits up to 20 s for a typing pause and gives a new renderer 60 s to draw.
    answerMs: 95_000
  },
  phone: {
    pointer: 'phone.json',
    previous: 'phone-previous.json',
    status: 'phone-status.json',
    commit: 'pageCommit',
    prefix: 'phone-',
    answerMs: 30_000
  }
}

function readIfThere(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** A file's bytes swapped in whole; null takes the file away. */
function replaceFile(path, text) {
  if (text === null) {
    rmSync(path, { force: true })
    return
  }
  writeFileSync(`${path}.tmp`, text, { mode: 0o600 })
  renameSync(`${path}.tmp`, path)
}

export const readPointer = (root, target) => readIfThere(join(root, TARGETS[target].pointer))

export function writePointer(root, target, text) {
  replaceFile(join(root, TARGETS[target].pointer), text)
}

/** The pointer in use for this main, or null when the app shows what it was packaged with. */
export function shownPointer(root, target, installed) {
  const pointer = JSON.parse(readPointer(root, target) ?? 'null')
  return pointer?.mainCommit === installed ? pointer : null
}

export function shownCommit(root, target, installed) {
  return shownPointer(root, target, installed)?.[TARGETS[target].commit] ?? null
}

/** The pointer moves last, so the app never sees half a build. */
export function installOverlay({ root, target, built, commit, mainCommit, stamp }) {
  const { prefix, commit: commitKey } = TARGETS[target]
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const dir = `${prefix}${commit.slice(0, 12)}-${stamp}`
  const staging = join(root, `.staging-${dir}`)
  cpSync(built, staging, { recursive: true, filter: (source) => !source.endsWith('/.vite') })
  renameSync(staging, join(root, dir))
  writePointer(root, target, `${JSON.stringify({ dir, [commitKey]: commit, mainCommit })}\n`)
  return dir
}

export const readPrevious = (root, target) => readIfThere(join(root, TARGETS[target].previous))

/** What a revert goes back to: the build shown before this one, not merely the next one on disk. */
export function writePrevious(root, target, text) {
  replaceFile(join(root, TARGETS[target].previous), text)
}

export function previousPointer(root, target, installed) {
  const pointer = JSON.parse(readIfThere(join(root, TARGETS[target].previous)) ?? 'null')
  return pointer?.mainCommit === installed && existsSync(join(root, pointer.dir)) ? pointer : null
}

/** Keeps the build in use, the one before it, and at least two: a window or a phone may still read the old one. */
export function pruneOverlays(root, target, current, previous) {
  const own = new RegExp(`^${TARGETS[target].prefix}[0-9a-f]{12}-\\d+$`)
  const age = (name) => Number(name.split('-').at(-1))
  const kept = new Set([current, previous].filter(Boolean))
  const builds = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && own.test(entry.name) && !kept.has(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => age(b) - age(a))
  for (const name of builds.slice(Math.max(0, KEPT_BUILDS - kept.size))) {
    rmSync(join(root, name), { recursive: true, force: true })
  }
}

/** The app's word on `target` written after `since`, or null when it stays silent. */
export async function appAnswer(root, target, since, accept, waitMs = TARGETS[target].answerMs) {
  const until = Date.now() + waitMs
  while (Date.now() < until) {
    try {
      const status = JSON.parse(readFileSync(join(root, TARGETS[target].status), 'utf8'))
      if (status.at >= since && accept(status)) {
        return status
      }
    } catch {
      // Not written yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return null
}
