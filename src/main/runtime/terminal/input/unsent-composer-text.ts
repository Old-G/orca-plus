import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { readTerminalComposerTypedText } from '#shared/terminal/input/terminal-composer-draft'
import { providerVisibleScreenHasComposerDraft } from './agent-composer-draft-reader'
import {
  agentComposerHoldsUnsentText,
  providerScreenHoldsUnsentText
} from './agent-composer-unsent-text'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import type { TerminalScreens } from '../output/terminal-screens'
import type { TrustedTerminalScreens } from '../output/trusted-terminal-screens'
import type { AntigravityMailGuard } from '../wait/antigravity-mail-guard'

export type UnsentComposerTextHost = {
  hasModel(ptyId: string): boolean
  prefersProvider(ptyId: string): boolean
  getOutputSequence(ptyId: string): number
  getPaneAgent(ptyId: string): TerminalAgent | null
  getLastDrivingInputAt(ptyId: string): number | null
  /** Every key since the process started or since a recorded Enter is known, and none is unsent. */
  knowsNothingTyped(ptyId: string): boolean
}

/** A provider frame names a composer only by its text; an empty Claude one is a bare `❯` row between frame lines. */
function showsClaudeComposer(
  frame: Pick<RuntimeVisibleTerminalState, 'lines' | 'composerDraft'> | null
): boolean {
  return (
    frame !== null &&
    (frame.composerDraft !== undefined ||
      frame.lines.some(
        (line, row) =>
          /^\s*❯\s*$/u.test(line) &&
          /─{3}/u.test(frame.lines[row - 1] ?? '') &&
          /─{3}/u.test(frame.lines[row + 1] ?? '')
      ))
  )
}

/** Whether an agent's composer still holds text a person typed and has not sent. */
export class UnsentComposerText {
  constructor(
    private readonly host: UnsentComposerTextHost,
    private readonly screens: TerminalScreens,
    private readonly trustedScreens: TrustedTerminalScreens,
    private readonly mailGuard: AntigravityMailGuard
  ) {}

  providerScreenHasDraft(ptyId: string, agent: TerminalAgent | null): boolean {
    if (!this.host.prefersProvider(ptyId)) {
      return false
    }
    const isAntigravity = this.mailGuard.isTarget(ptyId, agent)
    return providerVisibleScreenHasComposerDraft(
      this.screens.currentProviderFrame(ptyId),
      agent,
      isAntigravity,
      isAntigravity || this.host.getLastDrivingInputAt(ptyId) !== null
    )
  }

  /** Whether a restart would discard text the person typed; null when no current screen can tell.
   *  `composerMustShow` (Claude): also null while a menu, a dialog or a scrolled draft hides the composer. */
  private readNow(ptyId: string, composerMustShow = false): boolean | null {
    const isAntigravity = this.mailGuard.isTarget(ptyId)
    if (this.host.prefersProvider(ptyId) || !this.host.hasModel(ptyId)) {
      const frame = this.screens.currentProviderFrame(ptyId)
      const held = providerScreenHoldsUnsentText(
        frame,
        this.host.getPaneAgent(ptyId),
        isAntigravity
      )
      return composerMustShow && !held && !showsClaudeComposer(frame) ? null : held
    }
    const state = this.screens.wholeModel(ptyId)
    if (
      !state ||
      state.unrepaintedReflowGrid !== undefined ||
      state.outputSequence < this.host.getOutputSequence(ptyId) ||
      state.emulator.isSynchronizedOutput
    ) {
      return null
    }
    const agent = isAntigravity ? 'antigravity' : this.host.getPaneAgent(ptyId)
    const cursor = state.emulator.getCursorLineContext()
    // Why 'normal': fullscreen Claude hides its caret without focus, which the reader trusts only there.
    const context: typeof cursor =
      cursor && (composerMustShow || agent === 'claude')
        ? { ...cursor, activeBuffer: 'normal' }
        : cursor
    const held = agentComposerHoldsUnsentText(context, agent)
    return composerMustShow && !held && readTerminalComposerTypedText(context) === null
      ? null
      : held
  }

  /** Unsent text shown right now; false while the screen is behind its output. */
  isHeld(ptyId: string): boolean {
    return this.readNow(ptyId) === true
  }

  /** `readNow` once the screen has caught up with its output. */
  async read(ptyId: string, composerMustShow = false): Promise<boolean | null> {
    try {
      await this.trustedScreens.catchUp(ptyId)
      // Why: after a relaunch only the provider has the screen of a terminal nothing has shown yet.
      if (!this.host.hasModel(ptyId) && this.readNow(ptyId) === null) {
        await this.screens.captureProviderFrame(ptyId)
      }
      return this.readNow(ptyId, composerMustShow)
    } catch {
      return null
    }
  }

  /** `read` for a restart no person chose. Claude's own usage-limit menu hides its composer, so what
   *  the screen can't tell the recorded input decides; with no proof the prompt is empty, it isn't. */
  async readBeforeRestart(ptyId: string, agent: TerminalAgent): Promise<boolean | null> {
    if (agent !== 'claude') {
      return this.read(ptyId)
    }
    return (await this.read(ptyId, true)) ?? !this.host.knowsNothingTyped(ptyId)
  }
}
