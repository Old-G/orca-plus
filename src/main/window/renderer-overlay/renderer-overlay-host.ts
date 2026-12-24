import { app, BrowserWindow, powerMonitor, type WebContents } from 'electron'
import { mkdirSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopRendererHtmlPath, swappedRendererHtmlPath } from '../desktop-bundle-paths'
import { reloadWithRendererCheckpoint } from '../renderer-relays/native-unload-coordinator'
import { isRendererDocumentNavigation } from '../security/renderer-document-navigation'
import {
  activeRendererOverlay,
  chooseRendererOverlay,
  RENDERER_OVERLAY_DIR,
  RENDERER_OVERLAY_POINTER,
  setActiveRendererOverlay
} from './renderer-overlay-selection'
import { createPhonePageOverlay, PHONE_PAGE_POINTER } from './phone-page-overlay'
import { createRendererOverlayBootGuard } from './renderer-overlay-boot-guard'

const STATUS_FILE = 'status.json'
const POINTER_SETTLE_MS = 200
// Reload in a typing pause, but never hold the change back for long.
const TYPING_PAUSE_S = 2
const TYPING_WAIT_CAP_MS = 20_000

let root: string | null = null

function mainCommit(): string {
  return typeof ORCA_BUILD_COMMIT === 'string' ? ORCA_BUILD_COMMIT : ''
}

/** What the ship script waits for: the window's own word on which renderer it runs. */
function writeStatus(state: 'active' | 'built-in' | 'rejected', extra: object = {}): void {
  if (!root) {
    return
  }
  try {
    const path = join(root, STATUS_FILE)
    const status = { state, mainCommit: mainCommit(), at: new Date().toISOString(), ...extra }
    writeFileSync(`${path}.tmp`, JSON.stringify(status))
    renameSync(`${path}.tmp`, path)
  } catch (error) {
    console.warn('[renderer-overlay] status not written:', error)
  }
}

/** Drops the overlay for this run and the next ones; the packaged renderer takes over on the next load. */
function rejectOverlay(reason: string): void {
  const rejected = activeRendererOverlay()
  if (!rejected || !root) {
    return
  }
  console.error(`[renderer-overlay] ${rejected.rendererCommit} dropped: ${reason}`)
  setActiveRendererOverlay(null)
  // A pointer left behind would be tried again on every start.
  rmSync(join(root, RENDERER_OVERLAY_POINTER), { force: true })
  writeStatus('rejected', { rendererCommit: rejected.rendererCommit, reason })
}

function selectOverlay(following: boolean): void {
  if (!root) {
    return
  }
  const choice = chooseRendererOverlay(root, mainCommit())
  // rejectOverlay removes the pointer itself; its verdict stays in the status file.
  if (
    following &&
    choice.kind === 'built-in' &&
    choice.reason === 'none' &&
    !activeRendererOverlay()
  ) {
    return
  }
  setActiveRendererOverlay(choice.kind === 'overlay' ? choice.overlay : null)
  if (choice.kind === 'built-in') {
    writeStatus('built-in', { reason: choice.reason })
  }
}

function reloadSwappedWindows(except?: WebContents): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (
      !window.isDestroyed() &&
      window.webContents !== except &&
      swappedRendererHtmlPath(window.webContents.getURL())
    ) {
      void reloadWithRendererCheckpoint(window.webContents).catch((error: unknown) =>
        // The document refused to unload over unsaved work: it stays, and its next reload swaps it.
        console.warn('[renderer-overlay] window kept its renderer:', error)
      )
    }
  }
}

async function typingPause(): Promise<void> {
  const until = Date.now() + TYPING_WAIT_CAP_MS
  while (powerMonitor.getSystemIdleTime() < TYPING_PAUSE_S && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

/** Call before the first window loads: picks the renderer and follows later changes of the pointer. */
export function startRendererOverlay(): void {
  if (root || (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)) {
    return
  }
  const dir = join(app.getPath('userData'), RENDERER_OVERLAY_DIR)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    root = dir
    selectOverlay(false)
    const phonePage = createPhonePageOverlay(dir, mainCommit())
    void phonePage.start()
    let settle: ReturnType<typeof setTimeout> | undefined
    let phoneSettle: ReturnType<typeof setTimeout> | undefined
    const watcher = watch(dir, (_event, name) => {
      if (name === PHONE_PAGE_POINTER) {
        clearTimeout(phoneSettle)
        phoneSettle = setTimeout(() => void phonePage.check(), POINTER_SETTLE_MS)
        return
      }
      if (name !== null && name !== RENDERER_OVERLAY_POINTER) {
        return
      }
      clearTimeout(settle)
      settle = setTimeout(() => {
        void typingPause().then(() => {
          selectOverlay(true)
          reloadSwappedWindows()
        })
      }, POINTER_SETTLE_MS)
    })
    watcher.on('error', (error) => console.warn('[renderer-overlay] watch failed:', error))
    watcher.unref()
  } catch (error) {
    // The packaged renderer always works; an overlay must never stop a start.
    console.warn('[renderer-overlay] off for this run:', error)
  }
}

/** Watches each overlay document the main window loads until it has drawn, else falls back. */
export function guardRendererOverlay(contents: WebContents): void {
  createRendererOverlayBootGuard({
    contents,
    isOverlayUrl: (url) =>
      activeRendererOverlay() !== null &&
      isRendererDocumentNavigation(pathToFileURL(desktopRendererHtmlPath('index.html')).href, url),
    onBooted: () =>
      writeStatus('active', { rendererCommit: activeRendererOverlay()?.rendererCommit }),
    onFailed: (reason, reload) => {
      const wasActive = activeRendererOverlay() !== null
      rejectOverlay(reason)
      // Other windows run the same broken build.
      if (wasActive) {
        reloadSwappedWindows(contents)
      }
      if (reload && !contents.isDestroyed()) {
        void contents.loadFile(desktopRendererHtmlPath('index.html')).catch(() => {})
      }
    }
  })
}
