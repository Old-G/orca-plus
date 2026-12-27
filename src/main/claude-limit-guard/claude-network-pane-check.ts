// Custom build (claude-network-continue): whether a pane may still be typed into after a long wait.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { CLAUDE_NETWORK_LINK_BACK_PROMPT } from './claude-network-stops'

/** Claude itself is in front of the pane; an editor or a shell there would take the nudge as input. */
export async function claudeHoldsPane(
  runtime: Pick<
    OrcaRuntimeService,
    'getTerminalPromptRequestBinding' | 'readCommandMarkForeground' | 'launchedAgentHostProvesAgent'
  >,
  handle: string,
  prompt: string
): Promise<boolean> {
  const { ptyId } = runtime.getTerminalPromptRequestBinding(handle)
  const front = await runtime.readCommandMarkForeground(ptyId, 'claude')
  // Why: Windows can only prove a lone shell. Minutes after a stop the session's own hooks are enough;
  // after an open-ended wait only proof is.
  return (
    front === 'agent' ||
    (front === 'unknown' &&
      prompt !== CLAUDE_NETWORK_LINK_BACK_PROMPT &&
      !runtime.launchedAgentHostProvesAgent(ptyId))
  )
}
