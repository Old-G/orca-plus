// Electron-free: shared by the pulse read worker and its client.
import type { PulseDraftStatus } from '../../../../shared/pulse-types'
import type { ListInboxOptions } from '../pulse-inbox'

export type PulseReadOps = {
  listInbox: [options?: ListInboxOptions]
  listDrafts: [status?: PulseDraftStatus]
}

export type PulseReadOp = keyof PulseReadOps

export type PulseReadWorkerRequest = {
  id: number
  /** pulse.db of this profile; the worker opens it read-only. */
  path: string
  op: PulseReadOp
  args: unknown[]
}

export type PulseReadWorkerResponse =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; error: string }
