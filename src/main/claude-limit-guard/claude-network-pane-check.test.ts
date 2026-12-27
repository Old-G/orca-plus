import { expect, it } from 'vitest'
import { claudeHoldsPane } from './claude-network-pane-check'

it.each([
  ['agent', true, true],
  ['shell', true, false],
  // An editor in front of the pane reads as unknown where the host can name the agent.
  ['unknown', true, false],
  ['unknown', false, true],
  ['shell', false, false]
] as const)('front %s, host names agents %s: may type %s', async (front, provable, expected) => {
  const runtime = {
    getTerminalPromptRequestBinding: () => ({ ptyId: 'p', processIncarnation: 'i', generation: 0 }),
    readCommandMarkForeground: async () => front,
    launchedAgentHostProvesAgent: () => provable
  }
  expect(await claudeHoldsPane(runtime, 'handle')).toBe(expected)
})
