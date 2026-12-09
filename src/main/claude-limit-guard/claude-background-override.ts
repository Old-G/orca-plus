// Custom build (claude-background-pause): the owner's «Run anyway» on the HQ badge — background work
// runs despite the current pause until that pause's reset; the next week's pause stops work again.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ClaudeBackgroundPause } from '../../shared/claude-background-pause'

// Why: readings name the same reset a few hundred ms apart; the next one must not bring the pause back.
const OVERRIDE_RESET_SLACK_MS = 5 * 60_000
const OVERRIDE_NO_RESET_MAX_AGE_MS = 7 * 24 * 60 * 60_000

/**
 * The owner's «run anyway» for one pause, next to the state file so the desktop app and a headless orcad
 * read the same one. It holds until that pause's reset: the next week's pause stops work again.
 */
export type ClaudeBackgroundOverrideFile = {
  accountId: string | null
  until: number | null
  setAt: number
}

export function claudeBackgroundOverridePath(statePath: string): string {
  return `${statePath.replace(/\.json$/, '')}-override.json`
}

export function readOverride(path: string): ClaudeBackgroundOverrideFile | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ClaudeBackgroundOverrideFile>
    return typeof parsed.setAt === 'number'
      ? { accountId: parsed.accountId ?? null, until: parsed.until ?? null, setAt: parsed.setAt }
      : null
  } catch {
    return null
  }
}

export function overrideHolds(
  override: ClaudeBackgroundOverrideFile | null,
  pause: ClaudeBackgroundPause,
  now: number
): boolean {
  if (!override || override.accountId !== pause.accountId) {
    return false
  }
  return override.until !== null
    ? now < override.until + OVERRIDE_RESET_SLACK_MS
    : pause.resumesAt === null && now - override.setAt < OVERRIDE_NO_RESET_MAX_AGE_MS
}

/** Writes the override for `pause`, or removes it (null: «Pause again», or no pause to turn off). */
export function writeOverride(
  path: string,
  pause: ClaudeBackgroundPause | null,
  now: number
): void {
  try {
    if (pause) {
      const file: ClaudeBackgroundOverrideFile = {
        accountId: pause.accountId,
        until: pause.resumesAt,
        setAt: now
      }
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`)
    } else {
      rmSync(path, { force: true })
    }
  } catch (error) {
    console.warn('[claude-background-pause] override write failed:', error)
  }
}
