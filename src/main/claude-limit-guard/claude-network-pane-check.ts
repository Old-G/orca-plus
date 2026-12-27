// Custom build (claude-network-continue): whether a pane may still be typed into after a network stop.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Claude itself is in front of the pane; an editor or a shell there would take the nudge as input. */
export async function claudeHoldsPane(
  runtime: Pick<
    OrcaRuntimeService,
    'getTerminalPromptRequestBinding' | 'readCommandMarkForeground' | 'launchedAgentHostProvesAgent'
  >,
  handle: string
): Promise<boolean> {
  const { ptyId } = runtime.getTerminalPromptRequestBinding(handle)
  const front = await runtime.readCommandMarkForeground(ptyId, 'claude')
  // Why: Windows can only prove a lone shell; minutes after a stop the session's own hooks are enough.
  return front === 'agent' || (front === 'unknown' && !runtime.launchedAgentHostProvesAgent(ptyId))
}
