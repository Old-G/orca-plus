import { expect, it } from 'vitest'
import { claudeHoldsPane } from './claude-network-pane-check'

it.each([
  ['agent', true, true],
  ['shell', true, false],
  // An editor in front of the pane reads as unknown where the host can name the agent.
  ['unknown', true, false],
  // Windows cannot name it: the session's own hooks are enough.
  ['unknown', false, true],
  ['shell', false, false]
] as const)('front %s, host names agents %s: may type %s', async (front, provable, mayType) => {
  const runtime = {
    parts: {
      input: {
        getTerminalPromptRequestBinding: () => ({
          ptyId: 'p',
          processIncarnation: 'i',
          generation: 0
        })
      },
      agents: {
        readCommandMarkForeground: async () => front,
        launchedAgentHostProvesAgent: () => provable
      }
    }
  }
  expect(await claudeHoldsPane(runtime, 'h')).toBe(mayType)
})
