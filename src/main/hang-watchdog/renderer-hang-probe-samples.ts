import fs from 'node:fs/promises'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import type { CrashReportBreadcrumbData } from '../../shared/crash-reporting/crash-reporting'
import { probeMacPressure, type MacPressure } from './hang-incident-snapshot'
import { MAX_NATIVE_HANG_REPORT_BYTES, sanitizeNativeHangReport } from './native-hang-report'

export type HangProbeTarget = { role: 'gpu' | 'renderer' | 'main'; pid: number }
export type HangProbeWorkerData = {
  kind: 'orca-hang-probe'
  directory: string
  probedAt: number
  targets: HangProbeTarget[]
}
export type HangProbeWorkerMessage =
  | { type: 'pressure'; pressure: MacPressure | null }
  | { type: 'stacks'; stacks: CrashReportBreadcrumbData }

const SAMPLE_TIMEOUT_MS = 15_000
const MAX_REPORT_FILES = 12
const REPORT_FILE = /^probe-(\d+)-(?:gpu|renderer|main)\.txt$/
const INPUT_PATH_THREADS =
  /com\.apple\.main-thread|\b(?:Compositor|VizCompositorThread|Chrome_IOThread|Chrome_ChildIOThread|GpuWatchdog)\b/
const LEAF_FRAMES = 4

/** Where each thread on the input and frame path spent the sample: its busiest path's innermost frames. */
export function summarizeHangProbeReport(report: string): string {
  const threads: string[] = []
  let path: string[] | null = null
  let label = ''
  let depth = -1
  const close = (): void => {
    if (path?.length) {
      threads.push(`${label}: ${path.slice(-LEAF_FRAMES).toReversed().join(' < ')}`)
    }
    path = null
  }
  for (const line of report.split('\n')) {
    const thread = /^ {4}(\d+) Thread_\w+(.*)$/.exec(line)
    if (thread) {
      close()
      const name = INPUT_PATH_THREADS.exec(thread[2]!)
      if (name) {
        path = []
        label = `${name[0]} ${thread[1]}`
        depth = -1
      }
      continue
    }
    if (!path) {
      continue
    }
    const frame = /^([\s+|!:]*)(\d+) (.+?)\s+\(in /.exec(line)
    // `sample` lists the busiest child first, so the first descent is the busiest path.
    if (!frame || frame[1]!.length <= depth) {
      close()
      continue
    }
    depth = frame[1]!.length
    path.push(`${frame[3]!.slice(0, 80)} ${frame[2]}`)
  }
  close()
  return threads.join('\n')
}

async function saveReport(directory: string, name: string, report: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  await fs.writeFile(join(directory, name), report, { mode: 0o600 })
  const reports = (await fs.readdir(directory))
    .filter((file) => REPORT_FILE.test(file))
    .sort((a, b) => Number(REPORT_FILE.exec(b)![1]) - Number(REPORT_FILE.exec(a)![1]))
  for (const stale of reports.slice(MAX_REPORT_FILES)) {
    await fs.unlink(join(directory, stale))
  }
}

async function sampleProcess(
  data: HangProbeWorkerData,
  target: HangProbeTarget,
  signal: AbortSignal
): Promise<string> {
  const { runProcess } = await import('@orca/process-host')
  const result = await runProcess({
    program: '/usr/bin/sample',
    args: [String(target.pid), '1', '10', '-file', '/dev/stdout'],
    timeoutMs: SAMPLE_TIMEOUT_MS,
    maxOutputBytes: MAX_NATIVE_HANG_REPORT_BYTES,
    killOnOutputLimit: true,
    signal
  })
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    return result.timedOut ? 'timed out' : result.outputTruncated ? 'too large' : 'failed'
  }
  const report = sanitizeNativeHangReport(result.stdout)
  if (!report) {
    return 'unreadable'
  }
  await saveReport(data.directory, `probe-${data.probedAt}-${target.role}.txt`, report).catch(
    () => {}
  )
  return summarizeHangProbeReport(report)
}

export async function serveHangProbe(data: HangProbeWorkerData): Promise<void> {
  const controller = new AbortController()
  const post = (message: HangProbeWorkerMessage): void => parentPort?.postMessage(message)
  const maySample = new Promise<void>((resolve) => {
    const stop = (): void => {
      controller.abort()
      resolve()
    }
    parentPort?.on('message', (message) => (message === 'sample' ? resolve() : stop()))
    parentPort?.once('close', stop)
  })
  try {
    post({
      type: 'pressure',
      pressure: await probeMacPressure(controller.signal).catch(() => null)
    })
    await maySample
    const stacks: CrashReportBreadcrumbData = {}
    // One at a time: a hang usually comes with a starved machine.
    for (const target of data.targets) {
      stacks[`${target.role}Stack`] = controller.signal.aborted
        ? 'skipped'
        : await sampleProcess(data, target, controller.signal).catch(() => 'failed')
    }
    post({ type: 'stacks', stacks })
  } finally {
    parentPort?.close()
  }
}
