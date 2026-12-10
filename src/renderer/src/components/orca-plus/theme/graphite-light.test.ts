// Custom build (graphite-light): picking «Графит светлый» puts `dark graphite-light` on <html>, writes
// Dark + the flag to settings, and one other pick takes it back; the palette in main.css clears 4.5:1.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  appearanceThemeChoice,
  appearanceThemeUpdate,
  applyGraphiteLightClass,
  GRAPHITE_LIGHT_CLASS
} from '../../../../../shared/orca-plus-graphite-light'
import { applyDocumentTheme } from '@/app-shell/appearance/document-theme'
import { setOrcaPlusThemeMode, type ThemeDeps } from './orca-plus-theme-actions'
import { themeModeOf } from './orca-plus-theme-mode'

function fakeRoot() {
  const classes = new Set<string>()
  return {
    classes,
    classList: {
      add: (...tokens: string[]) => tokens.forEach((t) => classes.add(t)),
      remove: (...tokens: string[]) => tokens.forEach((t) => classes.delete(t)),
      toggle: (token: string, force?: boolean) => {
        const on = force ?? !classes.has(token)
        if (on) {
          classes.add(token)
        } else {
          classes.delete(token)
        }
        return on
      }
    }
  }
}

/** Settings as a store would keep them, and the root the app paints from them. */
function fakeApp() {
  const root = fakeRoot()
  let settings: { theme: 'system' | 'dark' | 'light'; orcaPlusGraphiteLight?: boolean } = {
    theme: 'light'
  }
  const paint = () => {
    applyDocumentTheme(settings.theme, {
      root,
      disableTransitions: false,
      matchMedia: () => ({ matches: false })
    })
    applyGraphiteLightClass(root, settings.orcaPlusGraphiteLight === true)
  }
  return {
    root,
    get settings() {
      return settings
    },
    save: (update: Partial<typeof settings>) => {
      settings = { ...settings, ...update }
      paint()
    }
  }
}

describe('Graphite light in Settings → Appearance', () => {
  it('is Dark plus the flag: root gets dark + graphite-light, and the pick reads back', () => {
    const app = fakeApp()
    app.save(appearanceThemeUpdate('graphite-light'))
    expect(app.settings).toEqual({ theme: 'dark', orcaPlusGraphiteLight: true })
    expect([...app.root.classes].sort()).toEqual(['dark', GRAPHITE_LIGHT_CLASS])
    expect(appearanceThemeChoice(app.settings)).toBe('graphite-light')
  })

  it('one click on Light or Dark takes it back', () => {
    const app = fakeApp()
    app.save(appearanceThemeUpdate('graphite-light'))
    app.save(appearanceThemeUpdate('light'))
    expect(app.settings).toEqual({ theme: 'light', orcaPlusGraphiteLight: false })
    expect([...app.root.classes]).toEqual(['light'])
    expect(appearanceThemeChoice(app.settings)).toBe('light')
    app.save(appearanceThemeUpdate('graphite-light'))
    app.save(appearanceThemeUpdate('dark'))
    expect([...app.root.classes]).toEqual(['dark'])
    expect(appearanceThemeChoice(app.settings)).toBe('dark')
  })

  it('an unset flag keeps the stock themes', () => {
    expect(appearanceThemeChoice({ theme: 'dark' })).toBe('dark')
    expect(appearanceThemeChoice({ theme: 'light', orcaPlusGraphiteLight: true })).toBe('light')
    expect(appearanceThemeChoice(null)).toBe('system')
  })
})

describe('Graphite light in the HQ+ theme menu', () => {
  it('writes Dark with the flag; Dark clears it', () => {
    const calls: [string, boolean][] = []
    const deps: ThemeDeps = { apply: (theme, g) => calls.push([theme, g]), setAuto: () => {} }
    setOrcaPlusThemeMode('graphite-light', deps)
    setOrcaPlusThemeMode('dark', deps)
    expect(calls).toEqual([
      ['dark', true],
      ['dark', false]
    ])
    expect(themeModeOf('dark', 'off', true)).toBe('graphite-light')
    expect(themeModeOf('dark', 'off', false)).toBe('dark')
  })
})

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('Graphite light palette (main.css)', () => {
  const css = readFileSync(join(__dirname, '../../../assets/main.css'), 'utf8')
  const block =
    css.match(/\.graphite-light\.dark,\s*\.graphite-light \.dark \{([\s\S]*?)\n\}/)?.[1] ?? ''
  const palette = Object.fromEntries(
    [...block.matchAll(/--graphite-([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]])
  )

  it('has the owner palette and repaints the base tokens from it', () => {
    expect(palette).toEqual({
      window: '#333333',
      sidebar: '#2a2a2a',
      chat: '#363636',
      card: '#404040',
      user: '#444444',
      selection: '#4b4b4b',
      border: '#474747',
      text: '#f5f5f5',
      'muted-text': '#d0d0d0',
      primary: '#e8e8e8',
      'primary-text': '#1c1c1c',
      code: '#2c2c2c'
    })
    for (const token of [
      '--background',
      '--foreground',
      '--card',
      '--popover',
      '--sidebar',
      '--primary'
    ]) {
      expect(block).toMatch(new RegExp(`${token}: var\\(--graphite-`))
    }
  })

  it('keeps text at 4.5:1 or more on every surface it sits on', () => {
    const surfaces = ['window', 'sidebar', 'chat', 'card', 'user', 'selection', 'code']
    for (const surface of surfaces) {
      expect(contrast(palette.text, palette[surface]), `text on ${surface}`).toBeGreaterThanOrEqual(
        4.5
      )
    }
    for (const surface of ['window', 'sidebar', 'chat', 'card', 'user', 'selection', 'code']) {
      expect(
        contrast(palette['muted-text'], palette[surface]),
        `muted on ${surface}`
      ).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(palette['primary-text'], palette.primary)).toBeGreaterThanOrEqual(4.5)
  })

  it('HQ+ loads its graphite mapping', () => {
    const screen = readFileSync(join(__dirname, '../hq-plus/HqPlusScreen.tsx'), 'utf8')
    expect(screen).toContain("import './hq-plus-graphite-light.css'")
  })
})
