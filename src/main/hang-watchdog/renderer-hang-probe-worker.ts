import { SHARE_ENV } from 'node:worker_threads'
import type { CrashReportBreadcrumbData } from '../../shared/crash-reporting/crash-reporting'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import type { MacPressure } from './hang-incident-snapshot'
import type {
  HangProbeWorkerData,
  HangProbeWorkerMessage,
  HangProbeTarget
} from './renderer-hang-probe-samples'

const PRESSURE_TIMEOUT_MS = 3_000
const SAMPLES_TIMEOUT_MS = 60_000

let running = false

/** Spawns, reads and redacts `sample` off the main thread, one probe at a time. */
export function startHangProbeWorker(options: {
  entryPath: string
  directory: string
  probedAt: number
  targets: HangProbeTarget[]
  onSampled: (stacks: CrashReportBreadcrumbData) => void
}): { pressure: Promise<MacPressure | null> } {
  if (process.platform !== 'darwin' || running) {
    return { pressure: Promise.resolve(null) }
  }
  const workerData: HangProbeWorkerData = {
    kind: 'orca-hang-probe',
    directory: options.directory,
    probedAt: options.probedAt,
    targets: options.targets
  }
  let worker: ReturnType<typeof spawnWorkerThread>
  try {
    worker = spawnWorkerThread(options.entryPath, {
      name: 'orca-hang-probe',
      workerData,
      env: SHARE_ENV
    })
  } catch {
    return { pressure: Promise.resolve(null) }
  }
  running = true
  // Asked to stop rather than terminated: the worker must still reap its `sample` child.
  const deadline = setTimeout(() => worker.postMessage('abort'), SAMPLES_TIMEOUT_MS)
  deadline.unref()
  const pressure = new Promise<MacPressure | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), PRESSURE_TIMEOUT_MS)
    const finish = (value: MacPressure | null): void => {
      clearTimeout(timer)
      resolve(value)
    }
    worker.on('message', (message: HangProbeWorkerMessage) => {
      if (message.type === 'pressure') {
        finish(message.pressure)
      } else {
        options.onSampled(message.stacks)
      }
    })
    worker.on('error', () => finish(null))
    worker.once('exit', () => {
      running = false
      clearTimeout(deadline)
      finish(null)
    })
  })
  return { pressure }
}
