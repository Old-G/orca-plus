import { expect, it } from 'vitest'
import { claudeHoldsPane } from './claude-network-pane-check'
import {
  CLAUDE_NETWORK_LINK_BACK_PROMPT,
  claudeNetworkContinuePrompt
} from './claude-network-stops'

it.each([
  ['agent', true, true, true],
  ['shell', true, false, false],
  // An editor in front of the pane reads as unknown where the host can name the agent.
  ['unknown', true, false, false],
  // Windows cannot name it: allowed minutes after the stop, never after an open-ended wait.
  ['unknown', false, true, false],
  ['shell', false, false, false]
] as const)(
  'front %s, host names agents %s: may type soon %s, after a long wait %s',
  async (front, provable, soon, late) => {
    const runtime = {
      getTerminalPromptRequestBinding: () => ({
        ptyId: 'p',
        processIncarnation: 'i',
        generation: 0
      }),
      readCommandMarkForeground: async () => front,
      launchedAgentHostProvesAgent: () => provable
    }
    expect(await claudeHoldsPane(runtime, 'h', claudeNetworkContinuePrompt(1))).toBe(soon)
    expect(await claudeHoldsPane(runtime, 'h', CLAUDE_NETWORK_LINK_BACK_PROMPT)).toBe(late)
  }
)
