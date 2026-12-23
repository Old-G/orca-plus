import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRendererOverlayBootGuard } from './renderer-overlay-boot-guard'
import {
  chooseRendererOverlay,
  rendererPageOf,
  setActiveRendererOverlay
} from './renderer-overlay-selection'

const MAIN = 'a'.repeat(40)
const SCREEN = 'b'.repeat(40)
let root: string

function writeOverlay(pointer: object, pages = ['index.html', 'space.html', 'popout.html']): void {
  mkdirSync(join(root, 'build-1'))
  pages.forEach((page) => writeFileSync(join(root, 'build-1', page), ''))
  writeFileSync(join(root, 'current.json'), JSON.stringify(pointer))
}

describe('renderer overlay choice', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-overlay-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('a renderer built for this main is loaded', () => {
    writeOverlay({ dir: 'build-1', rendererCommit: SCREEN, mainCommit: MAIN })
    expect(chooseRendererOverlay(root, MAIN)).toEqual({
      kind: 'overlay',
      overlay: { dir: join(root, 'build-1'), rendererCommit: SCREEN }
    })
  })

  it('a renderer built for another main is not loaded', () => {
    writeOverlay({ dir: 'build-1', rendererCommit: SCREEN, mainCommit: 'c'.repeat(40) })
    expect(chooseRendererOverlay(root, MAIN)).toEqual({ kind: 'built-in', reason: 'other-main' })
    expect(chooseRendererOverlay(root, '')).toEqual({ kind: 'built-in', reason: 'other-main' })
  })

  it('a partial renderer is not loaded', () => {
    writeOverlay({ dir: 'build-1', rendererCommit: SCREEN, mainCommit: MAIN }, ['index.html'])
    expect(chooseRendererOverlay(root, MAIN)).toEqual({ kind: 'built-in', reason: 'invalid' })
  })

  it('a pointer cannot lead outside the overlay folder', () => {
    writeOverlay({ dir: '../build-1', rendererCommit: SCREEN, mainCommit: MAIN })
    expect(chooseRendererOverlay(root, MAIN)).toEqual({ kind: 'built-in', reason: 'invalid' })
    symlinkSync(join(root, 'build-1'), join(root, 'link'))
    writeFileSync(
      join(root, 'current.json'),
      JSON.stringify({ dir: 'link', rendererCommit: SCREEN, mainCommit: MAIN })
    )
    expect(chooseRendererOverlay(root, MAIN)).toEqual({ kind: 'built-in', reason: 'invalid' })
  })

  it('only pages of folders this run served count as Orca documents', () => {
    const dir = join(root, 'build-1')
    const url = pathToFileURL(join(dir, 'index.html')).href
    expect(rendererPageOf(url, '/app/renderer')).toBeNull()
    setActiveRendererOverlay({ dir, rendererCommit: SCREEN })
    setActiveRendererOverlay(null)
    expect(rendererPageOf(url, '/app/renderer')).toEqual({ dir, page: 'index.html' })
    expect(rendererPageOf(pathToFileURL(join(dir, 'x.html')).href, '/app/renderer')).toBeNull()
    expect(rendererPageOf('https://example.com/index.html', '/app/renderer')).toBeNull()
  })
})

describe('renderer overlay boot guard', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function guard(page: () => Promise<unknown>) {
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      executeJavaScript: page,
      forcefullyCrashRenderer: vi.fn()
    })
    const onBooted = vi.fn()
    const onFailed = vi.fn()
    createRendererOverlayBootGuard({
      contents: contents as never,
      isOverlayUrl: (url) => url === 'file:///overlay/index.html',
      onBooted,
      onFailed
    })
    return { contents, onBooted, onFailed }
  }
  const OVERLAY_URL = 'file:///overlay/index.html'

  it('a renderer that fails to load falls back to the built-in one', () => {
    const { contents, onFailed } = guard(async () => 'blank')
    contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', OVERLAY_URL, true)
    contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///app/index.html', true)
    expect(onFailed).not.toHaveBeenCalled()
    contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', OVERLAY_URL, true)
    expect(onFailed).toHaveBeenCalledExactlyOnceWith('load failed: ERR_FILE_NOT_FOUND', true)
  })

  it('a renderer that loads but never draws falls back', async () => {
    const { contents, onBooted, onFailed } = guard(async () => 'blank')
    contents.emit('did-navigate', {}, OVERLAY_URL)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(onFailed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(onFailed).toHaveBeenCalledOnce()
    expect(contents.forcefullyCrashRenderer).not.toHaveBeenCalled()
    expect(onBooted).not.toHaveBeenCalled()
  })

  it('a hung renderer is ended so the built-in one can load', async () => {
    const { contents, onFailed } = guard(() => new Promise(() => {}))
    contents.emit('did-navigate', {}, OVERLAY_URL)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(contents.forcefullyCrashRenderer).toHaveBeenCalledOnce()
    expect(onFailed).toHaveBeenCalledOnce()
  })

  it('an error screen after the first frame falls back', async () => {
    let seen = 'drawn'
    const { contents, onBooted, onFailed } = guard(async () => seen)
    contents.emit('did-navigate', {}, OVERLAY_URL)
    await vi.advanceTimersByTimeAsync(600)
    seen = 'crashed'
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onFailed).toHaveBeenCalledExactlyOnceWith('the app shell failed to render', true)
    expect(onBooted).not.toHaveBeenCalled()
  })

  it('a renderer that stays drawn is kept, also after a later crash', async () => {
    const { contents, onBooted, onFailed } = guard(async () => 'drawn')
    contents.emit('did-navigate', {}, OVERLAY_URL)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(onBooted).toHaveBeenCalledOnce()
    contents.emit('render-process-gone', {}, { reason: 'oom' })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(onFailed).not.toHaveBeenCalled()
  })
})
