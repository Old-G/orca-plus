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

export type HangProbeWorker = {
  status: 'started' | 'busy' | 'failed' | 'unsupported'
  pressure: Promise<MacPressure | null>
  /** Lets the worker go on from the pressure read to sampling. */
  sample: () => void
}

const notStarted = (status: HangProbeWorker['status']): HangProbeWorker => ({
  status,
  pressure: Promise.resolve(null),
  sample: () => {}
})

/** Spawns, reads and redacts `sample` off the main thread, one probe at a time. */
export function startHangProbeWorker(options: {
  entryPath: string
  directory: string
  probedAt: number
  targets: HangProbeTarget[]
  onSampled: (stacks: CrashReportBreadcrumbData) => void
}): HangProbeWorker {
  if (process.platform !== 'darwin') {
    return notStarted('unsupported')
  }
  if (running) {
    return notStarted('busy')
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
    return notStarted('failed')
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
  return { status: 'started', pressure, sample: () => worker.postMessage('sample') }
}
