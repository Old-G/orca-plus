// Router v3 T1 (owner 03.12): the 🤖 wired to Orca+ — the owner's own Slack token puts it on (a bot is
// not in his DMs), the emoji name and the switch come from the settings, read on every send.
import { slackOwnerReaction } from '../slack/slack-owner-actions'
import { hqAiMarks } from './hq-ai-marks'
import {
  hqIntakeMessages,
  hqRouterSeriesMs,
  hqRouterTakenMarker,
  hqRouterTakenMarkName,
  type HqRouterTaken,
  type HqRouterTakenSettings
} from './hq-router-taken'

export { hqRouterSeriesMs }

export function hqRouterTakenDeps(settings: () => HqRouterTakenSettings): HqRouterTaken {
  const marker = hqRouterTakenMarker({
    name: () => hqRouterTakenMarkName(settings()),
    react: async (channel, ts, name, on) => {
      const result = await slackOwnerReaction(channel, ts, name, on)
      if (result !== 'done' && result !== 'already') {
        throw new Error(result)
      }
    },
    warn: (message) => console.warn(message)
  })
  return (card, on) => {
    marker(card, on)
    // Owner 09.12: no chat has it now (Cancel, «не моё» twice) — the ai record ends too, no ✅ later.
    if (!on) {
      hqAiMarks()?.release(hqIntakeMessages(card))
    }
  }
}
