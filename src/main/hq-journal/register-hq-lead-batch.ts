import { createHash } from 'node:crypto'
import { guardedNativeDelivery } from './hq-guarded-native-delivery'
import {
  hqDeliverLeadBatch,
  hqLeadBatchGiveUp,
  hqLeadBatchSession,
  type BatchDelivery
} from './hq-lead-delivery'
import { createHqLeadBatch, HQ_LEAD_BATCH_FILE, parseHqLeadHeld } from './hq-lead-batch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqLeadBatch, HqLeadHeld } from './hq-lead-batch'

/** The delivery receipt id of one batch exactly as it was saved and sent. */
export function hqLeadBatchReceiptId(held: HqLeadHeld): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([held.sessionId, held.address, held.prompts]))
    .digest('hex')
    .slice(0, 32)
  return `${String(held.since).padStart(13, '0')}-${digest}`
}

export function registerHqLeadBatch(
  userData: string,
  delivery: BatchDelivery & Pick<HqThreadsDeps, 'pulse'>
): HqLeadBatch {
  const threadPulse = delivery.pulse
  const native = guardedNativeDelivery('hq-chat-send')
  // Custom build (hq-lead-batch): a Lead's messages from other chats wait here for one turn.
  const leadBatchFile = join(userData, HQ_LEAD_BATCH_FILE)
  const leadBatch = createHqLeadBatch({
    busy: (held) => {
      const status = getStructuredAgentSessionHost()?.readStatusSummary(
        hqLeadBatchSession(threadPulse, held)
      )?.status
      return status === 'working' || status === 'attention'
    },
    flush: async (held, prompt) => {
      const id = hqLeadBatchReceiptId(held)
      if (await native.receipt(id)) {
        return true
      }
      return hqDeliverLeadBatch({ ...delivery, sendHeld: native.deliver }, held, prompt, id)
    },
    // null until the chat host is up: without it the receipt store cannot be read.
    admitted: async (held) => {
      if (!getStructuredAgentSessionHost()) {
        return null
      }
      return Boolean(await native.receipt(hqLeadBatchReceiptId(held)))
    },
    giveUp: (held, prompt) =>
      hqLeadBatchGiveUp({ pulse: threadPulse, now: Date.now }, held, prompt),
    load: async () => parseHqLeadHeld(await readFile(leadBatchFile, 'utf8').catch(() => '[]')),
    // Why: written aside and renamed, so a crash mid-write cannot leave a cut file that reads as none.
    save: async (held) => {
      await writeFile(`${leadBatchFile}.tmp`, JSON.stringify(held))
      await rename(`${leadBatchFile}.tmp`, leadBatchFile)
    },
    now: Date.now,
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms)
      timer.unref?.()
      return () => clearTimeout(timer)
    },
    log: (message) => console.warn('[hq-lead-batch]', message)
  })
  void leadBatch.start()
  return leadBatch
}
