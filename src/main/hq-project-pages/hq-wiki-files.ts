// Custom build (hq): the HQ folder's markdown pages, for the HQ Wiki tab — listed with their first
// heading, read one at a time, and never outside the folder.
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { HqWikiEntry } from '../../shared/hq-project-pages'

/** Generated or private corners of HQ that are not pages to read. */
const SKIPPED_DIRS = new Set([
  '.git',
  '.strata',
  'chats',
  'node_modules',
  'page-templates',
  'scripts',
  '_archive'
])
const MAX_ENTRIES = 2000
const MAX_DEPTH = 4
const MAX_PAGE_BYTES = 2 * 1024 * 1024

export function headingOf(markdown: string): string | null {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
  const match = /^# (.+)$/m.exec(body)
  return match ? match[1].trim() : null
}

export async function listHqWikiEntries(hqPath: string): Promise<HqWikiEntry[]> {
  const entries: HqWikiEntry[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || entries.length >= MAX_ENTRIES) {
      return
    }
    const children = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const child of children) {
      if (entries.length >= MAX_ENTRIES) {
        return
      }
      const full = join(dir, child.name)
      if (child.isDirectory()) {
        if (!SKIPPED_DIRS.has(child.name) && !child.name.startsWith('.')) {
          await walk(full, depth + 1)
        }
      } else if (child.isFile() && child.name.endsWith('.md')) {
        const path = relative(hqPath, full).split(sep).join('/')
        const text = await readFile(full, 'utf8')
        entries.push({ path, title: headingOf(text) ?? child.name.replace(/\.md$/, '') })
      }
    }
  }
  await walk(hqPath, 0)
  return entries
}

async function readPageUnder(
  hqPath: string,
  folder: string,
  path: string,
  refusal: string
): Promise<string> {
  if (!path.endsWith('.md') || path.split(/[\\/]/).includes('..')) {
    throw new Error(refusal)
  }
  const hq = await realpath(hqPath)
  const root = await realpath(join(hqPath, folder))
  const target = await realpath(path)
  // Why the target's name too: a link called `x.md` may lead to a file that is not a page.
  const inside = (root === hq || root.startsWith(hq + sep)) && target.startsWith(root + sep)
  if (!inside || !target.endsWith('.md')) {
    throw new Error(refusal)
  }
  if ((await stat(target)).size > MAX_PAGE_BYTES) {
    throw new Error('This page is too large to show.')
  }
  return readFile(target, 'utf8')
}

/** A page by its HQ-relative path; refuses anything that is not a markdown file inside HQ. */
export async function readHqWikiPage(hqPath: string, relativePath: string): Promise<string> {
  if (relativePath.split(/[\\/]/).includes('..')) {
    throw new Error('Not an HQ page.')
  }
  return readPageUnder(hqPath, '', join(hqPath, relativePath), 'Not an HQ page.')
}

/** A plan as Progress names it, from HQ's root or whole; only a page inside `runs/`. */
export async function readHqRunsPage(hqPath: string, page: string): Promise<string> {
  const refusal = 'Only a page inside runs/ opens here.'
  if (page.split(/[\\/]/).includes('..')) {
    throw new Error(refusal)
  }
  const path = isAbsolute(page) ? page : join(hqPath, page)
  return readPageUnder(hqPath, 'runs', path, refusal)
}
