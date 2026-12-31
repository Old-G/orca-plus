import { createHash } from 'node:crypto'
import { writeHqLogFile } from '../hq-today/hq-router-log'
import { chatFolderGone } from '../orca-plus/waiting-replies/chat-folder-gone'
import { guardedNativeDelivery } from './hq-guarded-native-delivery'
import { hqGiveBackLeadBatch } from './hq-lead-give-back'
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
    .update(
      JSON.stringify([
        held.sessionId,
        held.address,
        held.prompts,
        ...(held.part ? [held.part] : [])
      ])
    )
    .digest('hex')
    .slice(0, 32)
  return `${String(held.since).padStart(13, '0')}-${digest}`
}

let reportsHeld:
  | ((session: { sessionId: string; address: string | null }) => boolean | null)
  | null = null

/** Custom build (T15): reports wait to be handed to this chat; null when that could not be read. */
export function hqLeadReportsHeld(session: {
  sessionId: string
  address: string | null
}): boolean | null {
  return reportsHeld?.(session) ?? null
}

export function registerHqLeadBatch(
  userData: string,
  delivery: BatchDelivery & Pick<HqThreadsDeps, 'pulse'>
): HqLeadBatch {
  const threadPulse = delivery.pulse
  const folderGone = (sessionId: string): boolean => {
    const host = getStructuredAgentSessionHost()
    return !!host && chatFolderGone(host, sessionId)
  }
  // Custom build (hq-lead-batch): a Lead's messages from other chats wait here for one turn.
  const leadBatchFile = join(userData, HQ_LEAD_BATCH_FILE)
  const working = (sessionId: string): boolean => {
    const status = getStructuredAgentSessionHost()?.readStatusSummary(sessionId)?.status
    return status === 'working' || status === 'attention'
  }
  // Ids and reasons only, never a message's text.
  const log = (message: string): void => {
    console.warn('[hq-lead-batch]', message)
    writeHqLogFile('hq-lead-batch.log', `${new Date().toISOString()} ${message}\n`)
  }
  const native = guardedNativeDelivery('hq-chat-send', log)
  // null until the chat host is up: without it the receipt store cannot be read.
  const admitted = async (held: HqLeadHeld): Promise<boolean | null> => {
    if (!getStructuredAgentSessionHost()) {
      return null
    }
    try {
      return Boolean(await native.receipt(hqLeadBatchReceiptId(held)))
    } catch (error) {
      log(`receipt of batch ${held.since} for ${held.sessionId} not read: ${String(error)}`)
      return null
    }
  }
  const paused = (): boolean => delivery.enabled?.() === false
  const leadBatch = createHqLeadBatch({
    paused,
    busy: (held) => working(hqLeadBatchSession(delivery, held)),
    flush: async (held, prompt) => {
      const before = await admitted(held)
      if (before !== false) {
        return before ?? 'unverified'
      }
      try {
        return await hqDeliverLeadBatch(
          { ...delivery, sendHeld: native.deliver, folderGone, working, log },
          held,
          prompt,
          hqLeadBatchReceiptId(held)
        )
      } catch (error) {
        // A send may fail after the chat took it; only the receipt tells.
        log(`batch ${held.since} for ${held.sessionId} failed: ${String(error)}`)
        return (await admitted(held)) ?? 'unverified'
      }
    },
    giveBack: (held, why, last) =>
      hqGiveBackLeadBatch(
        {
          ...native,
          pulse: threadPulse,
          openTabs: delivery.openTabs,
          planHeirs: delivery.planHeirs,
          working,
          paused,
          // Unknown tabs count as open: trying again is safer than giving up on the sender.
          canTake: (id) => delivery.openTabs?.()?.has(id) !== false && !folderGone(id),
          now: Date.now
        },
        held,
        why,
        last
      ),
    folderGone,
    admitted,
    giveUp: (held, prompt) =>
      hqLeadBatchGiveUp(
        { pulse: threadPulse, openTabs: delivery.openTabs, now: Date.now },
        held,
        prompt
      ),
    load: async () => {
      const text = await readFile(leadBatchFile, 'utf8').catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          return '[]'
        }
        throw error
      })
      // Why: throws on a cut file; parseHqLeadHeld alone would read it as «nothing held».
      JSON.parse(text)
      return parseHqLeadHeld(text)
    },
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
    log
  })
  reportsHeld = ({ sessionId, address }) =>
    leadBatch
      .undelivered()
      ?.some(
        (held) =>
          held.address === address ||
          held.sessionId === sessionId ||
          hqLeadBatchSession(delivery, held) === sessionId
      ) ?? null
  void leadBatch.start()
  return leadBatch
}
