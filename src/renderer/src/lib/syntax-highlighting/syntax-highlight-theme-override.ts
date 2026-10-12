import type { Theme } from '@pierre/highlights/core'
import { setSyntaxThemeOverride } from './syntax-highlighter'

// Custom build (custom-appearance-theme): the imported VS Code theme colors chat code in its own
// mode (light or dark) instead of Light+ / Dark+; null restores both defaults.

export type SyntaxHighlightThemeOverride = {
  mode: 'light' | 'dark'
  theme: Theme
}

let themeRevision = 0
let active: { light: string | null; dark: string | null } = { light: null, dark: null }
const themeListeners = new Set<() => void>()

/** Bumped whenever the themes change, so colored blocks re-tokenize. */
export function syntaxHighlightThemeRevision(): number {
  return themeRevision
}

export function subscribeSyntaxHighlightTheme(listener: () => void): () => void {
  themeListeners.add(listener)
  return () => themeListeners.delete(listener)
}

export async function setSyntaxHighlightThemeOverride(
  override: SyntaxHighlightThemeOverride | null
): Promise<void> {
  const next: { light: string | null; dark: string | null } = { light: null, dark: null }
  if (override) {
    next[override.mode] = override.theme.name
  }
  if (next.light === active.light && next.dark === active.dark) {
    return
  }
  await setSyntaxThemeOverride('light', override?.mode === 'light' ? override.theme : null)
  await setSyntaxThemeOverride('dark', override?.mode === 'dark' ? override.theme : null)
  active = next
  themeRevision += 1
  for (const listener of themeListeners) {
    listener()
  }
}
