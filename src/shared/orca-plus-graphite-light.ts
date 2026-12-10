// Custom build (graphite-light, owner 10.12): «Графит светлый» — a mid-grey take on the dark theme.
// It is a variant of Dark, not a third mode: the stock `theme` stays 'dark' (so code highlighting,
// terminal, icons and diffs keep their dark versions) and `orcaPlusGraphiteLight` puts one more class on
// <html>; main.css repaints the `.dark` tokens under it. Unset or false = the stock themes, one click back.
export const GRAPHITE_LIGHT_CLASS = 'graphite-light'

export type AppearanceThemeChoice = 'system' | 'dark' | 'light' | 'graphite-light'

export function isGraphiteLight(
  settings: { orcaPlusGraphiteLight?: unknown } | null | undefined
): boolean {
  return settings?.orcaPlusGraphiteLight === true
}

/** What the Appearance theme control shows as picked. */
export function appearanceThemeChoice(
  settings:
    | { theme?: 'system' | 'dark' | 'light'; orcaPlusGraphiteLight?: unknown }
    | null
    | undefined
): AppearanceThemeChoice {
  const theme = settings?.theme ?? 'system'
  return theme === 'dark' && isGraphiteLight(settings) ? 'graphite-light' : theme
}

/** The settings a pick writes: Graphite light = Dark + the flag; any other pick clears the flag. */
export function appearanceThemeUpdate(choice: AppearanceThemeChoice): {
  theme: 'system' | 'dark' | 'light'
  orcaPlusGraphiteLight: boolean
} {
  return choice === 'graphite-light'
    ? { theme: 'dark', orcaPlusGraphiteLight: true }
    : { theme: choice, orcaPlusGraphiteLight: false }
}

export function applyGraphiteLightClass(
  root: { classList: { toggle: (token: string, force?: boolean) => boolean } },
  on: boolean
): void {
  root.classList.toggle(GRAPHITE_LIGHT_CLASS, on)
}
