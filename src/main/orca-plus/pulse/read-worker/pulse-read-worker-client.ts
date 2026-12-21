// Custom build (T9d): the one pulse read worker, started on first read and released when idle.
// A read it cannot answer (crash, timeout, no file yet) runs on main as before, so nothing is lost.
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../../worker-threads/worker-thread-transport'
import type { PulseDraft, PulseDraftStatus, PulseInboxItem } from '../../../../shared/pulse-types'
import type { ListInboxOptions } from '../pulse-inbox'
import type {
  PulseReadOp,
  PulseReadOps,
  PulseReadWorkerRequest,
  PulseReadWorkerResponse
} from './pulse-read-worker-protocol'

const WORKER_ENTRY_FILENAME = 'pulse-read-worker-entry.js'
const OPERATION_TIMEOUT_MS = 10_000
const IDLE_TEARDOWN_MS = 60_000
const MAX_QUEUED_CALLS = 200

function spawnPulseReadWorker(): WorkerRequestTransport {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-pulse-read' }
  )
}

/** The same reads on main, for when the worker does not answer. */
export type PulseMainReads = {
  listInbox: (options?: ListInboxOptions) => PulseInboxItem[]
  listDrafts: (status?: PulseDraftStatus) => PulseDraft[]
}

export class PulseReadWorkerClient {
  private readonly queue: WorkerThreadRequestQueue<PulseReadWorkerRequest, PulseReadWorkerResponse>

  constructor(
    private readonly path: () => string,
    private readonly onMain: () => PulseMainReads,
    factory: WorkerThreadFactory = spawnPulseReadWorker,
    private readonly timeoutMs = OPERATION_TIMEOUT_MS
  ) {
    this.queue = new WorkerThreadRequestQueue({
      name: 'orca-pulse-read',
      factory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      maxConsecutiveDeaths: 2,
      queueCap: {
        maxQueuedCalls: MAX_QUEUED_CALLS,
        describeFull: (request) => `too many waiting pulse reads, ${request.op} refused`
      },
      awaitRetirement: false,
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `the pulse read worker timed out after ${ms}ms`,
      describeExit: (code) => `the pulse read worker exited with code ${code}`,
      describeCrashLoop: (lastError) => `the pulse read worker crashed repeatedly: ${lastError}`,
      onUnavailable: (error) => console.warn('[pulse] read worker unavailable:', error)
    })
  }

  listInbox(options?: ListInboxOptions): Promise<PulseInboxItem[]> {
    return this.read('listInbox', [options], () => this.onMain().listInbox(options)) as Promise<
      PulseInboxItem[]
    >
  }

  listDrafts(status?: PulseDraftStatus): Promise<PulseDraft[]> {
    return this.read('listDrafts', [status], () => this.onMain().listDrafts(status)) as Promise<
      PulseDraft[]
    >
  }

  private async read<Op extends PulseReadOp>(
    op: Op,
    args: PulseReadOps[Op],
    fallback: () => unknown
  ): Promise<unknown> {
    try {
      const response = await this.queue.dispatch(
        (id) => ({ id, path: this.path(), op, args: [...args] }),
        this.timeoutMs
      )
      if (response.ok) {
        return response.value
      }
      console.warn(`[pulse] read worker refused ${op}: ${response.error}`)
    } catch (error) {
      console.warn(`[pulse] read worker failed ${op}:`, error)
    }
    return fallback()
  }

  dispose(): void {
    this.queue.dispose()
  }
}
