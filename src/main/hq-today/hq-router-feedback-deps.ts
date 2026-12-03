// Custom build (router feedback R5a): router feedback wired to Orca+ — feed lines into the journal, the
// owner's ✅ with his Slack token. No text reply (owner 02.12).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { slackOwnerAck } from '../slack/slack-owner-actions'
import { logHqRouterSlackOwner } from './hq-router-log'
import {
  hqRouterDoneFeedback,
  hqRouterDoneSince,
  type HqRouterFeedbackDeps
} from './hq-router-feedback'

const DONE_CHECK_MS = 60_000
// Why a day: a chat closed while Orca+ was off still gets its ✅; older closes are history.
const DONE_SINCE_MS = 24 * 60 * 60_000

/**
 * R5c: when the done feedback first ran on this machine, kept in Orca+'s settings folder. The first
 * run writes «now», so a fresh install does not thank a day of chats at once; a later restart keeps
 * the mark and the day's catch-up works.
 */
export function hqRouterFeedbackEnabledAt(path: string, now: number): number {
  try {
    const kept = Number(readFileSync(path, 'utf-8').trim())
    if (Number.isFinite(kept) && kept > 0) {
      return kept
    }
  } catch {
    // no mark yet
  }
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${now}\n`)
  } catch (error) {
    console.warn('[hq-router] feedback mark not written:', error)
  }
  return now
}

export function hqRouterFeedbackDeps(runtime: OrcaRuntimeService): HqRouterFeedbackDeps {
  return {
    journal: (input) => runtime.pulseRecordJournal([input]).added > 0,
    chatName: (sessionId) => runtime.pulseRouter().chatName(sessionId),
    // Router v3 T3: the chat the answer went to (handoffs and Lead handovers), as the forward does.
    liveChat: (sessionId) => runtime.pulseRouter().liveChat(sessionId),
    ack: async (channel, ts) => {
      const result = await slackOwnerAck(channel, ts)
      // R5d: every outcome goes to hq-router.log — a missing-scope token used to leave no trace.
      logHqRouterSlackOwner('ack', result, { channel, ts })
    }
  }
}

/** R5a: once a minute, the 👾 tasks whose chat closed get their ✅. */
export function startHqRouterDoneFeedback(runtime: OrcaRuntimeService): () => void {
  const deps = hqRouterFeedbackDeps(runtime)
  const enabledAt = hqRouterFeedbackEnabledAt(
    join(getAppEnvironment().getPath('userData'), 'hq-router-feedback-since'),
    Date.now()
  )
  let running = false
  const tick = (): void => {
    if (running) {
      return
    }
    running = true
    void hqRouterDoneFeedback({
      ...deps,
      closedCards: () =>
        runtime.pulseRouter().closedCards(hqRouterDoneSince(Date.now(), enabledAt, DONE_SINCE_MS)),
      slackPlace: (key) => runtime.pulseRouter().slackPlace(key)
    })
      .catch((error: unknown) => console.warn('[hq-router] done feedback failed:', error))
      .finally(() => {
        running = false
      })
  }
  const timer = setInterval(tick, DONE_CHECK_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}
