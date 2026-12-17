import { hqDeliverLeadBatch, hqLeadBatchGiveUp, hqLeadBatchSession } from './hq-lead-delivery'
import { createHqLeadBatch, HQ_LEAD_BATCH_FILE, parseHqLeadHeld } from './hq-lead-batch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HqThreadsDeps } from './hq-journal-threads'
import type { HqDeliverDeps } from './hq-journal-send-live'
import type { HqLeadBatch } from './hq-lead-batch'

export function registerHqLeadBatch(
  userData: string,
  delivery: HqDeliverDeps & Pick<HqThreadsDeps, 'pulse' | 'leadSuccessor'>
): HqLeadBatch {
  const threadPulse = delivery.pulse
  // Custom build (hq-lead-batch): a Lead's messages from other chats wait here for one turn.
  const leadBatchFile = join(userData, HQ_LEAD_BATCH_FILE)
  const leadBatch = createHqLeadBatch({
    busy: (held) => {
      const status = getStructuredAgentSessionHost()?.readStatusSummary(
        hqLeadBatchSession(threadPulse, held)
      )?.status
      return status === 'working' || status === 'attention'
    },
    flush: (held, prompt) => hqDeliverLeadBatch(delivery, held, prompt),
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
