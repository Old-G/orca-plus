// Custom build (router feedback R5a): router feedback wired to Orca+ — feed lines into the journal, the
// owner's ✅ with his Slack token, the thanks as an Approve card the main process sends on his word.
import { holdOwnSlackMessage } from '../orca-plus/outgoing-approval/outgoing-own-calls'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { slackOwnerAck } from '../slack/slack-owner-actions'
import { hqRouterDoneFeedback, type HqRouterFeedbackDeps } from './hq-router-feedback'

const DONE_CHECK_MS = 60_000
// Why a day: a chat closed while Orca+ was off still gets its thanks; older closes are history.
const DONE_SINCE_MS = 24 * 60 * 60_000

export function hqRouterFeedbackDeps(runtime: OrcaRuntimeService): HqRouterFeedbackDeps {
  return {
    journal: (input) => runtime.pulseRecordJournal([input]).added > 0,
    chatName: (sessionId) => runtime.pulseRouter().chatName(sessionId),
    liveChat: (sessionId) => runtime.pulseLiveSessionOf(sessionId),
    ack: async (channel, ts) => {
      const result = await slackOwnerAck(channel, ts)
      if (result !== 'done' && result !== 'already') {
        console.info('[hq-router] ✅ not put:', result, channel, ts)
      }
    },
    holdThanks: (thanks) => {
      if (!holdOwnSlackMessage(thanks)) {
        console.warn('[hq-router] thanks card not held (gate not up)', thanks.channel)
      }
    }
  }
}

/** R5a: once a minute, the 👾 tasks whose chat closed get their ✅ and thanks card. */
export function startHqRouterDoneFeedback(runtime: OrcaRuntimeService): () => void {
  const deps = hqRouterFeedbackDeps(runtime)
  let running = false
  const tick = (): void => {
    if (running) {
      return
    }
    running = true
    void hqRouterDoneFeedback({
      ...deps,
      closedCards: () => runtime.pulseRouter().closedCards(Date.now() - DONE_SINCE_MS),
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
