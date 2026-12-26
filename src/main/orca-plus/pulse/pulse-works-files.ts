// Custom build (hx-work-card): the plan files behind the work cards — reading them (T2) and marking a
// work whose plan is gone (HX T2f 11.12; marked, never deleted).
import type { Stats } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { PulseCore } from './pulse-core'
import { text } from './pulse-row-fields'
import type { HqWorkPlanFile } from './pulse-works'

/** Where the closed rows of a long plan go, in `runs/<plan>/`. */
export const CLOSED_ROWS_FILES = ['decisions.md', 'itogi.md']

function fileIdOf(info: Stats): string | null {
  return info.ino && info.birthtimeMs && info.nlink === 1
    ? [info.dev, info.ino, info.birthtimeMs].join(':')
    : null
}

// Why one line for the whole process: the mirror and the window open the database each for itself, and a
// list of files read before a rename must not be written after it.
let lastSync: Promise<unknown> = Promise.resolve()

export function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = lastSync.then(run, run)
  lastSync = next
  return next
}

/** What tells a plan's file from another one under the same name; null when the disk cannot say. */
export function hqPlanFileId(path: string): Promise<string | null> {
  return stat(path).then(fileIdOf, () => null)
}

/** The Lead plans in `runsDir` (top level only; folders hold the rows' files). */
export async function readHqWorkPlans(runsDir: string): Promise<HqWorkPlanFile[]> {
  const names = (await readdir(runsDir)).filter((name) => name.endsWith('.md'))
  // Why: one plan that cannot be read (removed mid-scan, no access) must not stop the other cards.
  const files = await Promise.all(
    names.map(async (name): Promise<HqWorkPlanFile | null> => {
      const path = join(runsDir, name)
      try {
        const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)])
        const fileId = fileIdOf(info)
        const key = name.slice(0, -3)
        const closedTexts = await Promise.all(
          CLOSED_ROWS_FILES.map((file) =>
            readFile(join(runsDir, key, file), 'utf8').catch(() => '')
          )
        )
        return { fileId, key, path, text, closedTexts, mtime: info.mtimeMs }
      } catch {
        return null
      }
    })
  )
  return files.filter((file): file is HqWorkPlanFile => file !== null)
}

function missingOnDisk(path: string): Promise<boolean> {
  return stat(path).then(
    () => false,
    (error: unknown) =>
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

/** The names whose known plan is still on disk in another HQ folder: the file here is a different plan. */
export async function plansElsewhere(
  core: PulseCore,
  files: readonly HqWorkPlanFile[]
): Promise<Set<string>> {
  const pathOf = core.db.prepare('SELECT plan_path FROM works WHERE key = ?')
  const names = await Promise.all(
    files.map(async ({ key, path, fileId }) => {
      const row = pathOf.get(key)
      const old = row ? text(row, 'plan_path') : path
      const there = old === path ? null : await hqPlanFileId(old)
      // Why the id too: one folder can be written in two ways.
      return there !== null && there !== fileId ? [key] : []
    })
  )
  return new Set(names.flat())
}

/**
 * Marks the live rows whose plan is gone: its file no longer exists (removed, renamed, moved), or it
 * sits in `runsDir`, was read in this pass and is no Lead plan any more. A file that exists but could
 * not be read keeps its row as is. Nothing is deleted. Returns the number of rows marked.
 */
export async function retireGoneWorks(
  core: PulseCore,
  runsDir: string,
  files: readonly HqWorkPlanFile[],
  liveKeys: readonly string[]
): Promise<number> {
  const live = new Set(liveKeys)
  const read = new Set(files.map((file) => file.path))
  const prefix = `${runsDir}${sep}`
  const candidates = core.db
    .prepare('SELECT key, plan_path FROM works WHERE gone_at IS NULL')
    .all()
    .map((row) => ({ key: text(row, 'key'), path: text(row, 'plan_path') }))
    .filter((row) => !live.has(row.key))
  const gone: typeof candidates = []
  for (const row of candidates) {
    const notAPlan = row.path.startsWith(prefix) && read.has(row.path)
    if (notAPlan || (await missingOnDisk(row.path))) {
      gone.push(row)
    }
  }
  if (gone.length === 0) {
    return 0
  }
  let marked = 0
  core.transaction(() => {
    const now = core.clock.now()
    // Why the plan_path guard: a sync that ran meanwhile may have moved the key to a live plan.
    const mark = core.db.prepare(
      'UPDATE works SET gone_at = ? WHERE key = ? AND plan_path = ? AND gone_at IS NULL'
    )
    for (const row of gone) {
      marked += Number(mark.run(now, row.key, row.path).changes)
    }
  })
  return marked
}
