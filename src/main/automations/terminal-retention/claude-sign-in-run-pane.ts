// Custom build (sign-in-catch-up): the pane of a run Claude turned away at the sign-in, before the run
// starts again elsewhere. The limit guard would later type «continue» into a pane it holds, so such a
// pane is closed first — only the run's own, and only when nobody has used it.
import { basename } from 'node:path'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { ReleaseSignInPane } from '../dispatch/claude-sign-in-catch-up'
import { claudeSignInFacts } from '../dispatch/claude-sign-in-facts'
import { runOwnHandle, type RunOwnHandleRuntime } from './runtime-run-terminal-retention'
import { runTabWasFocused } from './run-terminal-workspace-session'

type RuntimeParts = OrcaRuntimeService['parts']

type SignInPaneRuntime = RunOwnHandleRuntime & {
  parts: {
    agents: Pick<RuntimeParts['agents'], 'getAgentStatusRowsForPane'>
    sessions: Parameters<typeof runTabWasFocused>[0]
    views: Pick<RuntimeParts['views'], 'readTerminalClientUse'>
    tabClose: Pick<RuntimeParts['tabClose'], 'closeTerminal'>
  }
}

export function createReleaseSignInPane(runtime: SignInPaneRuntime): ReleaseSignInPane {
  return async (readonlyRun) => {
    const run = readonlyRun as AutomationRun
    const { terminalPaneKey: paneKey, terminalPtyId: ptyId, signInRefusal } = run
    if (!paneKey || !signInRefusal) {
      return 'clear'
    }
    const rows = runtime.parts.agents
      .getAgentStatusRowsForPane(paneKey)
      .filter((row) => !row.providerSessionOnly)
    if (rows.some((row) => row.state !== 'done')) {
      return 'wait'
    }
    // Why: per-account folders give one session several paths; its file name stays.
    const session = basename(signInRefusal.transcriptPath)
    if (
      rows.some(
        ({ providerSession }) =>
          providerSession?.transcriptPath && basename(providerSession.transcriptPath) !== session
      )
    ) {
      return 'moved'
    }
    if (!claudeSignInFacts()?.heldPaneKeys().includes(paneKey)) {
      return 'clear'
    }
    const handle = runOwnHandle(runtime, run)
    if (
      !handle ||
      !ptyId ||
      runTabWasFocused(runtime.parts.sessions, run) ||
      runtime.parts.views.readTerminalClientUse(ptyId) !== 'unused'
    ) {
      return 'wait'
    }
    await runtime.parts.tabClose.closeTerminal(handle)
    return 'clear'
  }
}
