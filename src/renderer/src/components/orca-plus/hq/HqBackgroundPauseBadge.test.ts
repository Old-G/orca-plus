import { describe, expect, it } from 'vitest'
import { backgroundPauseSaveError } from './HqBackgroundPauseBadge'

describe('backgroundPauseSaveError (Codex P2 09.12)', () => {
  it('shows the main process reason without Electron’s prefix', () => {
    expect(
      backgroundPauseSaveError(
        new Error(
          "Error invoking remote method 'claudeLimitGuard:setBackgroundPauseOverride': Error: Pause again could not be saved: background work keeps running."
        )
      )
    ).toBe('Pause again could not be saved: background work keeps running.')
    expect(backgroundPauseSaveError('disk full')).toBe('disk full')
  })
})
