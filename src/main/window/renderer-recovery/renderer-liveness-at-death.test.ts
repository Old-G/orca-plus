import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const recorded: { name: string; data: Record<string, unknown> }[] = []
const pageAnswer = vi.hoisted(() => ({ next: (): Promise<unknown> => new Promise(() => {}) }))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getAppPath: () => '/app',
    getAppMetrics: () => [{ type: 'GPU', pid: 222 }]
  }
}))
vi.mock('../../observability', () => ({
  resolveObservabilityConsent: () => ({ localFileEnabled: true })
}))
vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/user-data'
}))
vi.mock('../../hang-watchdog/renderer-hang-capture', () => ({
  startRendererHangCapture: () => null
}))
vi.mock('../../crash-reporting/memory/pre-gone-pty-tree-memory', () => ({
  capturePtyTreeMemoryAtIncident: async () => null,
  renamePtyTreeMemoryDetails: () => ({})
}))
vi.mock('../../crash-reporting/breadcrumbs/durable-crash-breadcrumb', () => ({
  recordDurableCrashBreadcrumb: (name: string, data: Record<string, unknown>) =>
    recorded.push({ name, data }),
  recordCoalescedDurableCrashBreadcrumb: () => {}
}))
vi.mock('../../hang-watchdog/renderer-hang-probe-worker', () => ({
  startHangProbeWorker: () => ({ pressure: Promise.resolve({ systemMemorySwapUsedMB: 11_000 }) })
}))

function hungWindow(): BrowserWindow {
  const contents = Object.assign(new EventEmitter(), {
    id: 7,
    isDestroyed: () => false,
    isDevToolsOpened: () => false,
    getOSProcessId: () => 111,
    mainFrame: { executeJavaScript: () => pageAnswer.next() }
  })
  const window = Object.assign(new EventEmitter(), {
    id: 1,
    webContents: contents,
    isDestroyed: () => false,
    isMinimized: () => false,
    isVisible: () => true,
    isFocused: () => true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tracker and the probe use only the members above.
  return window as unknown as BrowserWindow
}

const probes = (): Record<string, unknown>[] =>
  recorded.filter((crumb) => crumb.name === 'renderer_hang_probe').map((crumb) => crumb.data)

describe('renderer hang probe', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers({ now: 1_000_000 })
    recorded.length = 0
    pageAnswer.next = () => new Promise(() => {})
  })
  afterEach(() => vi.useRealTimers())

  async function track(window: BrowserWindow): Promise<void> {
    const { trackRendererLivenessAtDeath } = await import('./renderer-liveness-at-death')
    trackRendererLivenessAtDeath(window)
  }
  async function hang(window: BrowserWindow): Promise<void> {
    window.emit('unresponsive')
    await vi.dynamicImportSettled()
    await vi.advanceTimersByTimeAsync(5_000)
  }

  it('a second unresponsive without a recovery is recorded too', async () => {
    const window = hungWindow()
    await track(window)

    await hang(window)
    await vi.advanceTimersByTimeAsync(38_000)
    await hang(window)

    expect(probes()).toMatchObject([
      { unresponsiveForMs: 0, pageAnswered: false, systemMemorySwapUsedMB: 11_000 },
      { unresponsiveForMs: 43_000, pageAnswered: false }
    ])
  })

  it('keeps only known fields of the page answer', async () => {
    const window = hungWindow()
    await track(window)
    pageAnswer.next = async () => ({
      frames: 60,
      frameWindowMs: 1_000,
      activeView: 'Ann wrote: hello',
      lastTypedAt: 990_000,
      draft: 'hello'
    })

    await hang(window)

    const [probe] = probes()
    expect(probe).toMatchObject({ pageAnswered: true, frames: 60, pageLastTypedAgoMs: 10_000 })
    expect(JSON.stringify(probe)).not.toMatch(/hello/)
  })

  it('stops recording a window that keeps flapping', async () => {
    const window = hungWindow()
    await track(window)

    for (let index = 0; index < 40; index++) {
      await hang(window)
      window.emit('responsive')
    }
    expect(probes().length).toBe(6)
  })
})
