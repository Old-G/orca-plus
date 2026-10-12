import type { Theme, ThemeSyntaxSettings } from '@pierre/highlights/core'
import {
  setSyntaxHighlightThemeOverride,
  type SyntaxHighlightThemeOverride
} from '@/lib/syntax-highlighting/syntax-highlight-theme-override'
import {
  isDarkVscodeThemeBase,
  type ImportedVscodeTheme,
  type VscodeTokenColorRule
} from '../../../../shared/vscode-theme/vscode-theme-types'

// Custom build (custom-appearance-theme): chat code is colored with the imported theme, the way
// Monaco is, in the theme's own mode; the other mode keeps Light+ / Dark+.

// Why a table: chat code is highlighted with Zed-style scopes, an imported VS Code theme colors
// TextMate scopes. Each Zed scope reads the TextMate scopes VS Code's Dark+ / Light+ give the
// same code, first one the theme colors wins. A scope the theme leaves alone stays unset, so the
// highlighter falls back to its parent scope or the theme's text color, as VS Code would.
const ZED_SCOPE_SOURCES: Readonly<Record<string, readonly string[]>> = {
  comment: ['comment'],
  'comment.doc': ['comment.block.documentation', 'comment'],
  string: ['string'],
  'string.regex': ['string.regexp'],
  'string.escape': ['constant.character.escape'],
  'string.special.symbol': ['constant.other.symbol'],
  number: ['constant.numeric'],
  boolean: ['constant.language.boolean', 'constant.language'],
  'constant.builtin': ['constant.language'],
  constant: ['variable.other.constant', 'constant'],
  variable: ['variable'],
  'variable.special': ['variable.language'],
  'variable.parameter': ['variable.parameter', 'variable'],
  keyword: ['keyword', 'storage.type', 'storage.modifier'],
  'keyword.control': ['keyword.control'],
  'keyword.import': ['keyword.control.import', 'keyword.control'],
  operator: ['keyword.operator'],
  type: ['entity.name.type', 'support.type'],
  'type.builtin': ['support.type.primitive', 'support.type'],
  function: ['entity.name.function', 'support.function'],
  'function.builtin': ['support.function'],
  constructor: ['entity.name.function'],
  tag: ['entity.name.tag'],
  'tag.component.jsx': ['support.class.component', 'entity.name.tag'],
  attribute: ['entity.other.attribute-name'],
  property: ['variable.other.property', 'support.type.property-name'],
  punctuation: ['punctuation'],
  'punctuation.special': ['punctuation.definition.template-expression'],
  'punctuation.list_marker': ['punctuation.definition.list.begin.markdown'],
  preproc: ['meta.preprocessor'],
  title: ['markup.heading', 'entity.name.section'],
  emphasis: ['markup.italic'],
  'emphasis.strong': ['markup.bold'],
  'text.literal': ['markup.inline.raw'],
  link_text: ['string.other.link'],
  link_uri: ['markup.underline.link'],
  enum: ['entity.name.type.enum', 'entity.name.type'],
  variant: ['variable.other.enummember'],
  label: ['entity.name.label'],
  namespace: ['entity.name.namespace', 'entity.name.type.module'],
  'diff.minus': ['markup.deleted'],
  'diff.plus': ['markup.inserted'],
  embedded: ['meta.embedded'],
  selector: ['entity.other.attribute-name.class.css'],
  'selector.pseudo': ['entity.other.attribute-name.pseudo-class.css']
}

function ruleSelectors(rule: VscodeTokenColorRule): string[] {
  const scope = rule.scope
  const list = Array.isArray(scope) ? scope : typeof scope === 'string' ? scope.split(',') : []
  return list.map((selector) => selector.trim()).filter(Boolean)
}

/** VS Code's pick for one scope: the most specific matching selector, the later rule on a tie.
 *  Descendant selectors (`a b`) are skipped: a single scope has no parents to match them. */
function settingsForScope(
  rules: readonly VscodeTokenColorRule[],
  scope: string
): VscodeTokenColorRule['settings'] | null {
  let best: VscodeTokenColorRule['settings'] | null = null
  let bestDepth = 0
  for (const rule of rules) {
    for (const selector of ruleSelectors(rule)) {
      if (selector.includes(' ') || (scope !== selector && !scope.startsWith(`${selector}.`))) {
        continue
      }
      const depth = selector.split('.').length
      if (depth >= bestDepth && (rule.settings.foreground || rule.settings.fontStyle)) {
        best = rule.settings
        bestDepth = depth
      }
    }
  }
  return best
}

function toSyntaxSettings(
  settings: VscodeTokenColorRule['settings']
): ThemeSyntaxSettings | undefined {
  const fontStyle = settings.fontStyle ?? ''
  const style: ThemeSyntaxSettings = {
    ...(settings.foreground ? { color: settings.foreground } : {}),
    ...(fontStyle.includes('italic') ? { font_style: 'italic' } : {}),
    ...(fontStyle.includes('bold') ? { font_weight: 700 } : {})
  }
  return Object.keys(style).length > 0 ? style : undefined
}

/** The imported VS Code theme as the Zed-style theme chat code is highlighted with. */
export function toHighlightsTheme(theme: ImportedVscodeTheme): Theme {
  const dark = isDarkVscodeThemeBase(theme.base)
  const globalRule = theme.tokenColors.find((rule) => ruleSelectors(rule).length === 0)
  const text = theme.colors['editor.foreground'] ?? globalRule?.settings.foreground
  const background = theme.colors['editor.background'] ?? globalRule?.settings.background
  const syntax: Record<string, ThemeSyntaxSettings> = {}
  for (const [zedScope, sources] of Object.entries(ZED_SCOPE_SOURCES)) {
    for (const source of sources) {
      const settings = settingsForScope(theme.tokenColors, source)
      const style = settings ? toSyntaxSettings(settings) : undefined
      if (style) {
        syntax[zedScope] = style
        break
      }
    }
  }
  return {
    name: `orca-custom-${theme.id}`,
    appearance: dark ? 'dark' : 'light',
    style: {
      ...(text ? { text, 'editor.foreground': text } : {}),
      ...(background ? { background, 'editor.background': background } : {}),
      syntax
    }
  }
}

export function toSyntaxHighlightThemeOverride(
  theme: ImportedVscodeTheme
): SyntaxHighlightThemeOverride {
  return {
    mode: isDarkVscodeThemeBase(theme.base) ? 'dark' : 'light',
    theme: toHighlightsTheme(theme)
  }
}

export function applyCustomSyntaxTheme(theme: ImportedVscodeTheme | null): Promise<void> {
  return setSyntaxHighlightThemeOverride(theme ? toSyntaxHighlightThemeOverride(theme) : null)
}
