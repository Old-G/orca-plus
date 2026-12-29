import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { AutomaticPaneMover, UNSENT_INPUT, type AutomaticPaneMoveDeps } from './automatic-pane-move'

type ComposerReader = {
  composerHoldsUnsentText: (ptyId: string) => boolean
  readUnsentTextBeforeRestart: (
    ptyId: string,
    agent: AutomaticSwitchProvider
  ) => Promise<boolean | null>
}

/** The mover for real terminals: it leaves a pane alone while its composer holds unsent text. */
export function createUnsentTextPaneMover(
  composers: ComposerReader,
  notifier: () => RuntimeNotifier | null,
  deps: Omit<AutomaticPaneMoveDeps, 'onHeldForUnsentText' | 'readUnsentText'>
): AutomaticPaneMover {
  return new AutomaticPaneMover({
    ...deps,
    restartRefusalBeforeStop: (pty) =>
      deps.restartRefusalBeforeStop(pty) ??
      (composers.composerHoldsUnsentText(pty.ptyId) ? UNSENT_INPUT : null),
    readUnsentText: (ptyId, agent) => composers.readUnsentTextBeforeRestart(ptyId, agent),
    onHeldForUnsentText: (agent, { pty }) =>
      notifier()?.agentHeldForUnsentText?.(pty.ptyId, { agent, worktreeId: pty.worktreeId })
  })
}
