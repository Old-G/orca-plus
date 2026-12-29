// Custom build (claude-limit-guard): types the continue prompt into a stopped Claude terminal.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { CLAUDE_LIMIT_CONTINUE_PROMPT } from '../../shared/claude-limit-guard'
import { claudeHoldsPane } from './claude-network-pane-check'

const ESCAPE = '\x1b'
// Why: the TUI must settle the Esc before the prompt arrives, or both land in one input event.
const ESC_SETTLE_MS = 400

/** Esc + the prompt; a network nudge first makes sure Claude still holds the pane. */
export async function resumeTerminal(
  runtime: OrcaRuntimeService,
  paneKey: string,
  networkPrompt?: string,
  inputIsFree?: () => Promise<boolean>
): Promise<boolean | 'held'> {
  const handle = runtime.parts.records.getTerminalHandleForPaneKey(paneKey)
  if (!handle) {
    return false
  }
  const mayType = async (): Promise<boolean> =>
    networkPrompt === undefined || claudeHoldsPane(runtime, handle)
  if (!(await mayType())) {
    return false
  }
  await runtime.parts.input.sendTerminal(handle, { text: ESCAPE }, { inputKind: 'driving' })
  await new Promise((resolve) => setTimeout(resolve, ESC_SETTLE_MS))
  if (!(await mayType())) {
    return false
  }
  // Why: the owner may have typed while the Esc settled.
  if (inputIsFree && !(await inputIsFree())) {
    return 'held'
  }
  const text = networkPrompt ?? CLAUDE_LIMIT_CONTINUE_PROMPT
  await runtime.parts.input.sendTerminal(handle, { text, enter: true }, { inputKind: 'driving' })
  return true
}
