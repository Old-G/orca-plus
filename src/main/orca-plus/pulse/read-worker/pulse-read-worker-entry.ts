// Custom build (T9d): pulse.db reads off main. Its own read-only connection answers the heavy
// SELECTs the window and the CLI poll, so main stays free for clicks; writes stay on main.
import { parentPort } from 'node:worker_threads'
import Database from '../../../sqlite/sync-database'
import type { PulseCore } from '../pulse-core'
import { listDrafts } from '../pulse-drafts'
import { listInbox } from '../pulse-inbox'
import type { PulseDraftStatus } from '../../../../shared/pulse-types'
import type { ListInboxOptions } from '../pulse-inbox'
import type { PulseReadWorkerRequest, PulseReadWorkerResponse } from './pulse-read-worker-protocol'

let open: { path: string; db: Database.Database } | undefined

function readCore(path: string): PulseCore {
  if (open?.path !== path) {
    closePulseReadDb()
    const db = new Database(path, { readonly: true, fileMustExist: true })
    db.pragma('busy_timeout = 5000')
    db.pragma('query_only = ON')
    db.pragma('cache_size = -32768')
    open = { path, db }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listInbox/listDrafts read only `core.db`; this core has no writer, clock or generation.
  return { db: open.db } as unknown as PulseCore
}

export function handlePulseReadRequest(request: PulseReadWorkerRequest): PulseReadWorkerResponse {
  try {
    const core = readCore(request.path)
    const value =
      request.op === 'listInbox'
        ? listInbox(core, request.args[0] as ListInboxOptions | undefined)
        : listDrafts(core, request.args[0] as PulseDraftStatus | undefined)
    return { id: request.id, ok: true, value }
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export function closePulseReadDb(): void {
  open?.db.close()
  open = undefined
}

const port = parentPort
if (port) {
  port.on('message', (request: PulseReadWorkerRequest) => {
    port.postMessage(handlePulseReadRequest(request))
  })
  port.on('close', closePulseReadDb)
}
