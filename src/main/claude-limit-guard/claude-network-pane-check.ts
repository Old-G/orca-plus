// Custom build (claude-network-continue): whether a pane may still be typed into after a network stop.
import type { PaneAgentsPart } from '../runtime/agent-session/status/pane-agents-part'
import type { TerminalInputPart } from '../runtime/terminal/input/terminal-input-part'

/** Claude itself is in front of the pane; an editor or a shell there would take the nudge as input. */
export async function claudeHoldsPane(
  runtime: {
    parts: {
      input: Pick<TerminalInputPart, 'getTerminalPromptRequestBinding'>
      agents: Pick<PaneAgentsPart, 'readCommandMarkForeground' | 'launchedAgentHostProvesAgent'>
    }
  },
  handle: string
): Promise<boolean> {
  const { ptyId } = runtime.parts.input.getTerminalPromptRequestBinding(handle)
  const front = await runtime.parts.agents.readCommandMarkForeground(ptyId, 'claude')
  // Why: Windows can only prove a lone shell; minutes after a stop the session's own hooks are enough.
  return (
    front === 'agent' ||
    (front === 'unknown' && !runtime.parts.agents.launchedAgentHostProvesAgent(ptyId))
  )
}
