import type { WebContents } from 'electron'

const BOOT_DEADLINE_MS = 60_000
const PROBE_INTERVAL_MS = 500
// The root error screen can replace a first frame that drew fine.
const STEADY_PROBES = 4
const ERR_ABORTED = -3

// `app.root` is the boundary around the whole app (src/renderer/src/main.tsx).
const BOOT_PROBE = `(() => {
  if (document.querySelector('[data-chunk-recovery="app.root"]')) return 'crashed'
  return document.getElementById('root')?.childElementCount > 0 ? 'drawn' : 'blank'
})()`

type GuardedContents = Pick<
  WebContents,
  'on' | 'isDestroyed' | 'executeJavaScript' | 'forcefullyCrashRenderer'
>

/** A document that loads but never draws raises no Electron event, so ask the page itself. */
export function createRendererOverlayBootGuard(args: {
  contents: GuardedContents
  isOverlayUrl: (url: string) => boolean
  onBooted: () => void
  /** `reload` is false when crash recovery already reloads the window. */
  onFailed: (reason: string, reload: boolean) => void
}): void {
  const { contents, isOverlayUrl, onBooted, onFailed } = args
  let attempt = 0
  let deadline: ReturnType<typeof setTimeout> | undefined
  let awaitingAnswer = false

  const settle = (): void => {
    attempt += 1
    clearTimeout(deadline)
    deadline = undefined
  }
  const fail = (reason: string, reload: boolean): void => {
    settle()
    onFailed(reason, reload)
  }
  const probe = async (own: number): Promise<void> => {
    let drawn = 0
    while (own === attempt && !contents.isDestroyed()) {
      awaitingAnswer = true
      const seen = await contents.executeJavaScript(BOOT_PROBE).catch(() => 'blank')
      if (own !== attempt) {
        return
      }
      awaitingAnswer = false
      if (seen === 'crashed') {
        fail('the app shell failed to render', true)
        return
      }
      drawn = seen === 'drawn' ? drawn + 1 : 0
      if (drawn >= STEADY_PROBES) {
        settle()
        onBooted()
        return
      }
      await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS))
    }
  }

  contents.on('did-navigate', (_event, url) => {
    settle()
    if (!isOverlayUrl(url)) {
      return
    }
    deadline = setTimeout(() => {
      settle()
      // A spinning page would keep the next document from committing in its process.
      if (awaitingAnswer && !contents.isDestroyed()) {
        contents.forcefullyCrashRenderer()
      }
      onFailed('nothing drawn before the deadline', true)
    }, BOOT_DEADLINE_MS)
    awaitingAnswer = false
    void probe(attempt)
  })
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== ERR_ABORTED && isOverlayUrl(url)) {
      fail(`load failed: ${description}`, true)
    }
  })
  contents.on('render-process-gone', (_event, details) => {
    // Runs before recovery's delayed reload, which then picks the packaged renderer.
    if (deadline) {
      fail(`renderer ${details.reason} while starting`, false)
    }
  })
}
