import { loadavg } from 'node:os'
import { join } from 'node:path'
import { app, type BrowserWindow, type WebContents } from 'electron'
import {
  RENDERER_HANG_PROBE_GLOBAL,
  type RendererHangPageAnswer
} from '../../shared/crash-reporting/renderer-hang-probe-page'
import type { CrashReportBreadcrumbData } from '../../shared/crash-reporting/crash-reporting'
import { recordDurableCrashBreadcrumb } from '../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { resolveObservabilityConsent } from '../observability'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { resolveHangWatchdogWorkerPath } from './hang-watchdog-worker-path'
import type { HangProbeTarget } from './renderer-hang-probe-samples'
import { startHangProbeWorker } from './renderer-hang-probe-worker'

const PAGE_ANSWER_TIMEOUT_MS = 3_000
const MAIN_TICK_MS = 50
const MIN_INTERVAL_MS = 30_000
// Each probe adds up to two entries to the 30-entry breadcrumb ring.
const MAX_PROBES_PER_HOUR = 6
const MAX_PROBES_PER_HANG = 3
const HOUR_MS = 60 * 60_000
// An input main sent this late may still be on its way when the page stops counting.
const DELIVERY_GRACE_MS = 200
const MAX_COUNTED_INPUTS = 2_000
/** The kinds the page counts; releases, chars and gestures would look like lost input. */
const COUNTED_INPUTS: ReadonlySet<string> = new Set([
  'rawKeyDown',
  'keyDown',
  'mouseDown',
  'mouseMove',
  'mouseWheel'
])

export type RendererHangProbeContext = { hungSince: number; lastTypedAt: number | null }

let startedAt: number[] = []
let hangProbes = { hungSince: 0, count: 0 }
let skipped = 0

function admitProbe(now: number, hungSince: number): boolean {
  startedAt = startedAt.filter((at) => now - at < HOUR_MS)
  if (hangProbes.hungSince !== hungSince) {
    hangProbes = { hungSince, count: 0 }
  }
  const last = startedAt.at(-1)
  if (
    startedAt.length >= MAX_PROBES_PER_HOUR ||
    hangProbes.count >= MAX_PROBES_PER_HANG ||
    (last && now - last < MIN_INTERVAL_MS)
  ) {
    skipped++
    return false
  }
  hangProbes.count++
  startedAt.push(now)
  return true
}

/** Copies known fields only: page script could be anything by the time it answers. */
function pageFields(
  answer: unknown,
  probedAt: number,
  mainInputs: number[]
): CrashReportBreadcrumbData {
  if (!answer || typeof answer !== 'object') {
    return {}
  }
  const page: { [Key in keyof RendererHangPageAnswer]?: unknown } = answer
  const number = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null
  const flag = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null)
  const ago = (value: unknown): number | null => {
    const at = number(value)
    return at === null ? null : probedAt - at
  }
  const from = number(page.windowStartedAt)
  const to = number(page.windowEndedAt)
  return {
    frames: number(page.frames),
    frameWindowMs: from === null || to === null ? null : to - from,
    pageVisible: flag(page.pageVisible),
    pageFocused: flag(page.pageFocused),
    embeddedPageFocused: flag(page.embeddedPageFocused),
    pageInputs: number(page.inputsInWindow),
    // Counted over the page's own window, so the two numbers compare.
    mainInputs:
      from === null || to === null
        ? null
        : mainInputs.filter((at) => at >= from && at <= to - DELIVERY_GRACE_MS).length,
    pageLastTypedAgoMs: ago(page.lastTypedAt),
    pageLastPressedAgoMs: ago(page.lastPressedAt),
    pageLastMovedAgoMs: ago(page.lastMovedAt),
    activeView:
      typeof page.activeView === 'string' && /^[a-z-]{1,32}$/.test(page.activeView)
        ? page.activeView
        : null
  }
}

/** Asks the page for frames and input while counting what main itself sends and how long it stalls. */
async function measure(
  contents: WebContents,
  probedAt: number
): Promise<CrashReportBreadcrumbData> {
  const began = performance.now()
  const mainInputs: number[] = []
  let mainLongestPauseMs = 0
  let lastTick = began
  const onInput = (_event: unknown, input: { type: string }): void => {
    if (COUNTED_INPUTS.has(input.type) && mainInputs.length < MAX_COUNTED_INPUTS) {
      mainInputs.push(Date.now())
    }
  }
  const tick = (): void => {
    const at = performance.now()
    mainLongestPauseMs = Math.max(mainLongestPauseMs, Math.round(at - lastTick - MAIN_TICK_MS))
    lastTick = at
  }
  contents.on('input-event', onInput)
  const ticker = setInterval(tick, MAIN_TICK_MS)
  let timeout: ReturnType<typeof setTimeout> | undefined
  const unanswered = { pageAnswered: false }
  const answer = await Promise.race([
    // The frame call skips WebContents' wait for loading to stop, which a hung page may never do.
    Promise.resolve()
      .then(() =>
        contents.mainFrame.executeJavaScript(`globalThis.${RENDERER_HANG_PROBE_GLOBAL}?.() ?? null`)
      )
      .then(
        (page: unknown) => ({
          pageAnswered: true,
          pageAnswerMs: Math.round(performance.now() - began),
          ...pageFields(page, probedAt, mainInputs)
        }),
        () => ({ ...unanswered, pageFailed: true })
      ),
    new Promise<typeof unanswered>((resolve) => {
      // The second turn lets an answer that arrived while main stalled win over the timeout.
      timeout = setTimeout(() => {
        timeout = setTimeout(() => resolve(unanswered), MAIN_TICK_MS)
      }, PAGE_ANSWER_TIMEOUT_MS)
    })
  ])
  clearTimeout(timeout)
  tick()
  clearInterval(ticker)
  contents.off('input-event', onInput)
  return { mainInputs: mainInputs.length, ...answer, mainLongestPauseMs }
}

function sampleTargets(contents: WebContents): HangProbeTarget[] {
  const gpu = app.getAppMetrics().find((metric) => metric.type === 'GPU')
  return [
    ...(gpu ? [{ role: 'gpu' as const, pid: gpu.pid }] : []),
    { role: 'renderer', pid: contents.getOSProcessId() },
    { role: 'main', pid: process.pid }
  ]
}

export async function probeRendererHang(
  window: BrowserWindow,
  context: RendererHangProbeContext
): Promise<void> {
  const now = Date.now()
  const contents = window.webContents
  if (
    !resolveObservabilityConsent().localFileEnabled ||
    window.isDestroyed() ||
    contents.isDestroyed() ||
    contents.isDevToolsOpened() ||
    !admitProbe(now, context.hungSince)
  ) {
    return
  }
  const skippedSinceLast = skipped
  skipped = 0
  const windowState = {
    windowVisible: window.isVisible() && !window.isMinimized(),
    windowFocused: window.isFocused()
  }
  const probe = startHangProbeWorker({
    entryPath: resolveHangWatchdogWorkerPath(app.getAppPath(), app.isPackaged),
    directory: join(getCanonicalUserDataPath(), 'renderer-hang-probes'),
    probedAt: now,
    targets: sampleTargets(contents),
    onSampled: (stacks) =>
      recordDurableCrashBreadcrumb('renderer_hang_probe_stacks', { probedAt: now, ...stacks })
  })
  // Sampled only after the page counted its frames: `sample` pauses the process it reads.
  const measuring = measure(contents, now).finally(probe.sample)
  const [measured, pressure] = await Promise.all([measuring, probe.pressure])
  recordDurableCrashBreadcrumb('renderer_hang_probe', {
    probedAt: now,
    unresponsiveForMs: now - context.hungSince,
    ...measured,
    mainLastTypedAgoMs: context.lastTypedAt === null ? null : now - context.lastTypedAt,
    ...windowState,
    skippedSinceLast,
    stacksStatus: probe.status,
    load1: process.platform === 'win32' ? null : loadavg()[0]!,
    ...pressure
  })
}
