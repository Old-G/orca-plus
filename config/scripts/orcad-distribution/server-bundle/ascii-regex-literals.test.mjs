import { describe, expect, it } from 'vitest'
import { escapeRegexLiterals } from './ascii-regex-literals.mjs'

describe('escapeRegexLiterals', () => {
  it('escapes Cyrillic, full-width, escaped and astral characters in regex literals only', () => {
    const source =
      'const word = "да" // да\n' +
      'const a = /^(?:да|\\？)[?？]$/iu\n' +
      'const b = /\\\\я/\n' +
      'const c = /[😀]/u\n' +
      'const d = String.raw`я`\n'
    expect(escapeRegexLiterals(source, 'words.ts')).toBe(
      'const word = "да" // да\n' +
        'const a = /^(?:\\u0434\\u0430|\\uff1f)[?\\uff1f]$/iu\n' +
        'const b = /\\\\\\u044f/\n' +
        'const c = /[\\ud83d\\ude00]/u\n' +
        'const d = String.raw`я`\n'
    )
  })
})
