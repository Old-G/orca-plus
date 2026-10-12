import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ensurePierreHighlightsLoaded } from './pierre-highlights-loader'
import { loadedSyntaxHighlighter, loadSyntaxLanguage } from './syntax-highlighter'
import type { SyntaxColorScheme } from './syntax-color-scheme'
import {
  setSyntaxHighlightThemeOverride,
  subscribeSyntaxHighlightTheme,
  syntaxHighlightThemeRevision
} from './syntax-highlight-theme-override'
import {
  toHighlightsTheme,
  toSyntaxHighlightThemeOverride
} from '../custom-appearance/custom-appearance-syntax'
import type { ImportedVscodeTheme } from '../../../../shared/vscode-theme/vscode-theme-types'

beforeAll(async () => {
  await ensurePierreHighlightsLoaded()
})

const hubContrast: ImportedVscodeTheme = {
  id: 'hub-contrast',
  label: 'Hub Contrast',
  base: 'vs-dark',
  colors: { 'editor.foreground': '#ffffff', 'editor.background': '#191d21' },
  tokenColors: [
    { settings: { foreground: '#ffffff' } },
    { scope: ['keyword', 'storage.type'], settings: { foreground: '#ff2c6d' } }
  ],
  origin: { kind: 'vsix-file', fileName: 'hub.vsix' },
  importedAt: 1
}

async function keywordColor(scheme: SyntaxColorScheme): Promise<string | undefined> {
  await expect(loadSyntaxLanguage('ts')).resolves.toBe('ready')
  const highlighter = loadedSyntaxHighlighter('ts')
  if (!highlighter) {
    throw new Error('ts did not load')
  }
  const token = highlighter('const a = 1', scheme)
    .lines.flat()
    // @pierre/highlights keeps the trailing space in the keyword's token: `const `.
    .find((candidate) => candidate.content.trim() === 'const')
  return token?.color?.toLowerCase()
}

describe('imported theme in chat code', () => {
  it('colors its own mode with the imported theme and restores Dark+ when cleared', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeSyntaxHighlightTheme(listener)
    const before = syntaxHighlightThemeRevision()

    await setSyntaxHighlightThemeOverride(toSyntaxHighlightThemeOverride(hubContrast))

    expect(await keywordColor('dark')).toBe('#ff2c6d')
    expect(await keywordColor('light')).toBe('#0000ff')
    expect(syntaxHighlightThemeRevision()).toBe(before + 1)
    expect(listener).toHaveBeenCalledOnce()

    await setSyntaxHighlightThemeOverride(toSyntaxHighlightThemeOverride(hubContrast))
    expect(listener).toHaveBeenCalledOnce()

    await setSyntaxHighlightThemeOverride(null)
    expect(await keywordColor('dark')).toBe('#569cd6')
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
  })

  it('puts a light theme in the light slot', () => {
    expect(toSyntaxHighlightThemeOverride({ ...hubContrast, base: 'vs' }).mode).toBe('light')
    expect(toSyntaxHighlightThemeOverride({ ...hubContrast, base: 'hc-black' }).mode).toBe('dark')
  })

  it('maps TextMate scopes to the highlighter scopes the way VS Code picks them', () => {
    const theme = toHighlightsTheme({
      ...hubContrast,
      tokenColors: [
        { settings: { foreground: '#eeeeee' } },
        { scope: 'keyword', settings: { foreground: '#111111' } },
        { scope: 'keyword.control', settings: { foreground: '#222222', fontStyle: 'italic' } },
        { scope: 'source.ts keyword', settings: { foreground: '#999999' } },
        { scope: 'string, comment', settings: { foreground: '#333333' } },
        { scope: 'string', settings: { foreground: '#444444', fontStyle: 'bold' } }
      ]
    })
    expect(theme.appearance).toBe('dark')
    expect(theme.style.text).toBe('#ffffff')
    expect(theme.style.syntax).toMatchObject({
      keyword: { color: '#111111' },
      'keyword.control': { color: '#222222', font_style: 'italic' },
      string: { color: '#444444', font_weight: 700 },
      comment: { color: '#333333' }
    })
    expect(theme.style.syntax?.function).toBeUndefined()
  })
})
