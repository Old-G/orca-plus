// Custom build (claude-background-pause): the owner's «Run anyway» on the HQ badge — background work
// runs despite the current pause until that pause's reset; the next week's pause stops work again.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ClaudeBackgroundPause } from '../../shared/claude-background-pause'

// Why: readings name the same reset a few hundred ms apart; the next one must not bring the pause back.
const OVERRIDE_RESET_SLACK_MS = 5 * 60_000
const WEEK_MS = 7 * 24 * 60 * 60_000
const OVERRIDE_NO_RESET_MAX_AGE_MS = WEEK_MS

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
  if (override.until === null) {
    if (pause.resumesAt === null) {
      return now - override.setAt < OVERRIDE_NO_RESET_MAX_AGE_MS
    }
    // Why (Codex P2 09.12): a refresh named the reset of the week the owner turned off — still his choice.
    return (
      override.setAt > pause.resumesAt - WEEK_MS && now < pause.resumesAt + OVERRIDE_RESET_SLACK_MS
    )
  }
  if (now >= override.until + OVERRIDE_RESET_SLACK_MS) {
    return false
  }
  // Why (Codex P2 09.12): the slack matches readings of one reset; another reset is another window.
  return (
    pause.resumesAt === null ||
    Math.abs(pause.resumesAt - override.until) <= OVERRIDE_RESET_SLACK_MS
  )
}

/** The override that takes the reset a reading now names for the pause it was set in; null: nothing to adopt. */
export function overrideWithReset(
  override: ClaudeBackgroundOverrideFile | null,
  pause: ClaudeBackgroundPause
): ClaudeBackgroundOverrideFile | null {
  return override && override.until === null && pause.resumesAt !== null
    ? { ...override, until: pause.resumesAt }
    : null
}

/** What the badge and the log say when the owner's choice could not be saved (Codex P2 09.12). */
export function overrideNotSaved(on: boolean): string {
  return on
    ? 'Run anyway could not be saved: background work stays paused.'
    : 'Pause again could not be saved: background work keeps running.'
}

/** Writes the override file whole or not at all (a full disk keeps the old one), or removes it (null);
 *  false when the disk refused. */
export function writeOverrideFile(
  path: string,
  file: ClaudeBackgroundOverrideFile | null
): boolean {
  const temp = `${path}.tmp`
  try {
    if (file) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`)
      renameSync(temp, path)
    } else {
      rmSync(path, { force: true })
    }
    return true
  } catch (error) {
    console.warn('[claude-background-pause] override write failed:', error)
    // Why (Codex P2 r2 09.12): a failed cleanup is still «not saved», never an exception in evaluate.
    try {
      rmSync(temp, { force: true, recursive: true })
    } catch {
      // The next write replaces a leftover temp file.
    }
    return false
  }
}

/** Writes the override for `pause`, or removes it (null: «Pause again», or no pause to turn off);
 *  false when it could not be saved, so the pause is as it was. */
export function writeOverride(
  path: string,
  pause: ClaudeBackgroundPause | null,
  now: number
): boolean {
  return writeOverrideFile(
    path,
    pause ? { accountId: pause.accountId, until: pause.resumesAt, setAt: now } : null
  )
}
