// Custom build (renderer-overlay): a renderer shipped into the profile replaces the packaged one, so a
// screen change needs a window reload and no restart. Written by scripts/orca-plus-screen.mjs.
import { lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RENDERER_OVERLAY_DIR = 'renderer-overlay'
export const RENDERER_OVERLAY_POINTER = 'current.json'
export const RENDERER_PAGES = ['index.html', 'space.html', 'popout.html'] as const

export type RendererOverlay = { dir: string; rendererCommit: string }
export type RendererOverlayChoice =
  | { kind: 'overlay'; overlay: RendererOverlay }
  | { kind: 'built-in'; reason: 'none' | 'other-main' | 'invalid' }

const COMMIT = /^[0-9a-f]{40}$/

function isPlainEntry(path: string, kind: 'file' | 'directory'): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  return (kind === 'file' ? stat?.isFile() : stat?.isDirectory()) === true
}

/** Reads the pointer; anything but a whole renderer built for exactly this main means the packaged one. */
export function chooseRendererOverlay(root: string, mainCommit: string): RendererOverlayChoice {
  let pointer: { dir?: unknown; rendererCommit?: unknown; mainCommit?: unknown } | null
  try {
    pointer = JSON.parse(readFileSync(join(root, RENDERER_OVERLAY_POINTER), 'utf8'))
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    return { kind: 'built-in', reason: missing ? 'none' : 'invalid' }
  }
  const { dir: name, rendererCommit, mainCommit: builtFor } = pointer ?? {}
  if (
    typeof name !== 'string' ||
    !/^[\w-]+$/.test(name) ||
    typeof rendererCommit !== 'string' ||
    !COMMIT.test(rendererCommit)
  ) {
    return { kind: 'built-in', reason: 'invalid' }
  }
  if (!COMMIT.test(mainCommit) || builtFor !== mainCommit) {
    return { kind: 'built-in', reason: 'other-main' }
  }
  const dir = join(root, name)
  if (
    !isPlainEntry(dir, 'directory') ||
    !RENDERER_PAGES.every((page) => isPlainEntry(join(dir, page), 'file'))
  ) {
    return { kind: 'built-in', reason: 'invalid' }
  }
  return { kind: 'overlay', overlay: { dir, rendererCommit } }
}

let active: RendererOverlay | null = null
// Windows still showing an earlier overlay keep their trust until they reload.
const activatedDirs = new Set<string>()

export function activeRendererOverlay(): RendererOverlay | null {
  return active
}

export function setActiveRendererOverlay(overlay: RendererOverlay | null): void {
  active = overlay
  if (overlay) {
    activatedDirs.add(overlay.dir)
  }
}

export function rendererDirs(builtInDir: string): string[] {
  return [builtInDir, ...activatedDirs]
}

/** The page file when `url` is one of Orca's own pages in a directory this run has served. */
export function rendererPageOf(
  url: string,
  builtInDir: string
): { dir: string; page: string } | null {
  let path: string
  try {
    if (new URL(url).protocol !== 'file:') {
      return null
    }
    path = fileURLToPath(url)
  } catch {
    return null
  }
  const page = basename(path)
  const dir = dirname(path)
  const isOwn =
    rendererDirs(builtInDir).includes(dir) && (RENDERER_PAGES as readonly string[]).includes(page)
  return isOwn ? { dir, page } : null
}
