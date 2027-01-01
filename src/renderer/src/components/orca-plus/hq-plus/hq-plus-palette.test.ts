import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyHqPlusPalette } from './hq-plus-theme'

function fakeRoot() {
  const attrs = new Map<string, string>()
  return {
    attrs,
    setAttribute: (name: string, value: string) => void attrs.set(name, value),
    removeAttribute: (name: string) => void attrs.delete(name)
  }
}

describe('applyHqPlusPalette', () => {
  it('puts the palette on the root for graphite and takes it off for classic', () => {
    const root = fakeRoot()
    applyHqPlusPalette(root, 'graphite')
    expect(root.attrs.get('data-hqp-palette')).toBe('graphite')
    applyHqPlusPalette(root, 'midnight')
    expect(root.attrs.get('data-hqp-palette')).toBe('midnight')
    applyHqPlusPalette(root, 'classic')
    expect(root.attrs.has('data-hqp-palette')).toBe(false)
  })
})

describe('hq-plus-palette.css', () => {
  const css = readFileSync(
    join(__dirname, '../../../../../shared/hq-plus-views/hq-plus-palette.css'),
    'utf8'
  )
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '')

  it('matches nothing unless the palette attribute is on <html> (classic = the old look)', () => {
    const selectors = rules
      .split('{')
      .slice(0, -1)
      .map((chunk) => chunk.split('}').pop() ?? '')
      .flatMap((sel) => sel.split(','))
      .map((sel) => sel.trim())
      .filter(Boolean)
    expect(selectors.length).toBeGreaterThan(0)
    for (const sel of selectors) {
      expect(sel).toContain("[data-hqp-palette='graphite']")
    }
  })

  it('sets only tokens, no decoration rules', () => {
    const declarations = rules
      .split('{')
      .slice(1)
      .flatMap((chunk) => (chunk.split('}')[0] ?? '').split(';'))
      .map((d) => d.trim())
      .filter(Boolean)
    expect(declarations.every((d) => d.startsWith('--hqp-'))).toBe(true)
  })

  it('gives both themes the same set of tokens', () => {
    const blocks = rules.split('}').filter((b) => b.includes('{'))
    const names = blocks.map((b) => [...b.matchAll(/(--hqp-[a-z0-9-]+):/g)].map((m) => m[1]).sort())
    expect(names).toHaveLength(2)
    expect(names[1]).toEqual(expect.arrayContaining(names[0]!.filter((n) => n !== '--hqp-hi')))
  })
})

describe('hq-plus-midnight.css', () => {
  const css = readFileSync(
    join(__dirname, '../../../../../shared/hq-plus-views/hq-plus-midnight.css'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector = '', body = '']) => ({
    selector: selector.trim().replace(/\s+/g, ' '),
    names: [...body.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]!)
  }))

  it('midnight leaves classic, graphite and Graphite light alone', () => {
    for (const { selector } of rules) {
      for (const one of selector.split(/,\s*(?![^(]*\))/)) {
        expect(one.trim()).toMatch(
          /^html(\.light\[data-hqp-palette='midnight'\]|\[data-hqp-palette='midnight'\]:not\(\.light\):not\(\.graphite-light\)) \.hq-plus/
        )
      }
    }
  })

  it('midnight recolours states in the overview only, not in a chat beside it', () => {
    const recolouring = rules.filter(({ names }) => names.some((n) => n.startsWith('--color-')))
    expect(recolouring.length).toBeGreaterThan(0)
    expect(recolouring.every(({ selector }) => selector.includes('.hqp-overview'))).toBe(true)
  })

  it('midnight declares no token twice in one rule', () => {
    for (const { names } of rules) {
      expect(names).toEqual([...new Set(names)])
    }
  })
})
