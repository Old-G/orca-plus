import { dirname, join } from 'node:path'
import { resolveMainBundleDir } from '../worker-threads/worker-thread-entry-path'
import {
  activeRendererOverlay,
  rendererDirs,
  rendererPageOf
} from './renderer-overlay/renderer-overlay-selection'

// This module may land in out/main/chunks; renderer and preload outputs sit beside out/main.
function desktopBundleOutDir(): string {
  return join(resolveMainBundleDir(__dirname), '..')
}

function builtInRendererDir(): string {
  return join(desktopBundleOutDir(), 'renderer')
}

export function desktopRendererHtmlPath(fileName: string): string {
  return join(activeRendererOverlay()?.dir ?? builtInRendererDir(), fileName)
}

/** Every place this run may have loaded `fileName` from; a window keeps its document across a swap. */
export function trustedRendererHtmlPaths(fileName: string): string[] {
  return rendererDirs(builtInRendererDir()).map((dir) => join(dir, fileName))
}

/** Where a reload of `url` must go when the renderer was swapped since; null = reload in place. */
export function swappedRendererHtmlPath(url: string): string | null {
  const current = rendererPageOf(url, builtInRendererDir())
  if (!current) {
    return null
  }
  const next = desktopRendererHtmlPath(current.page)
  return dirname(next) === current.dir ? null : next
}

/** Same Orca page, served from the packaged renderer on one side and a swapped-in one on the other. */
export function isRendererSwapNavigation(currentUrl: string, nextUrl: string): boolean {
  const from = rendererPageOf(currentUrl, builtInRendererDir())
  const to = rendererPageOf(nextUrl, builtInRendererDir())
  return from !== null && to !== null && from.page === to.page && from.dir !== to.dir
}

export function desktopPreloadPath(): string {
  return join(desktopBundleOutDir(), 'preload', 'index.js')
}
