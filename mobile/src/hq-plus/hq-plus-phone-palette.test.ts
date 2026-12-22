import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio, hexToRgb, over, type Rgba } from '../../../src/shared/color/rgba-contrast'
import type { MobileColorScheme } from '../theme/mobile-theme'
import { overviewPalette } from './hq-overview-phone-theme'
import {
  HQP_MAC_PALETTE,
  HQP_PAPER_BADGES,
  hqpBadgeColors,
  hqpPalette
} from './hq-plus-phone-palette'

const MAC_DIR = join(__dirname, '../../../src/renderer/src/components/orca-plus/hq-plus')
const css = ['hq-plus.css', 'hq-plus-paper.css', 'hq-plus-palette.css']
  .map((file) => readFileSync(join(MAC_DIR, file), 'utf8'))
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')

function declared(selector: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const [, selectors = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors.split(',').some((one) => one.trim().replace(/\s+/g, ' ') === selector)) {
      for (const [, name = '', value = ''] of body.matchAll(/(--hqp-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
        found.set(name, value.trim())
      }
    }
  }
  return found
}

// Weakest selector first, as the browser cascades them.
const MAC_SELECTORS: Record<MobileColorScheme, string[]> = {
  dark: ['.hq-plus', "html[data-hqp-palette='graphite']:not(.light) .hq-plus"],
  light: ['.hq-plus', 'html.light .hq-plus', "html.light[data-hqp-palette='graphite'] .hq-plus"]
}

function macTokens(scheme: MobileColorScheme): (name: string) => string | undefined {
  const tokens = new Map(MAC_SELECTORS[scheme].flatMap((selector) => [...declared(selector)]))
  const read = (name: string): string | undefined => {
    const value = tokens.get(name)
    const link = value?.match(/^var\((--hqp-[a-z0-9-]+)\)$/)?.[1]
    return link ? read(link) : value
  }
  return read
}

const MAC_NAME: Partial<Record<string, string>> = {
  bg2: 'bg-2',
  soft2: 'soft-2',
  line2: 'line-2',
  ink: 'ice-ink',
  amberInk: 'amber-ink',
  redInk: 'red-ink',
  slack: 'src-slack',
  gmail: 'src-gmail',
  router: 'src-router'
}

function color(value: string): Rgba {
  if (value.startsWith('#')) {
    return hexToRgb(value)
  }
  const [r = 0, g = 0, b = 0, a = 1] = (value.match(/[\d.]+/g) ?? []).map(Number)
  return [r, g, b, a]
}

const SCHEMES = ['dark', 'light'] as const

describe('HQ+ palette on the phone', () => {
  it("the phone's HQ+ colours are the Mac's in light and dark", () => {
    for (const scheme of SCHEMES) {
      const mac = macTokens(scheme)
      const expected = Object.fromEntries(
        Object.keys(HQP_MAC_PALETTE[scheme]).map((key) => [
          key,
          mac(`--hqp-${MAC_NAME[key] ?? key}`)
        ])
      )
      expect(HQP_MAC_PALETTE[scheme], scheme).toEqual(expected)
    }
    for (const [tone, { fill, ink }] of Object.entries(HQP_PAPER_BADGES)) {
      const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, selectors = '']) => /^\s*html\.light\s+\.hq-plus\s+\.hqp-badge/.test(selectors))
        .filter(([, selectors = '']) => selectors.includes(`[data-tone='${tone}']`))
        .map(([, , body = '']) => body)
        .join('\n')
      expect(rules.match(/--hqp-badge-fill:\s*(#\w+)/)?.[1], tone).toBe(fill)
      expect([...rules.matchAll(/--hqp-badge-ink:\s*(#\w+)/g)].at(-1)?.[1], tone).toBe(ink)
    }
  })

  it('every text colour holds 4.5:1 on every ground it is drawn on', () => {
    const weak: string[] = []
    for (const scheme of SCHEMES) {
      const p = hqpPalette(scheme)
      const overview = overviewPalette(scheme)
      const check = (name: string, text: string, ground: string, under = p.card): void => {
        const ratio = contrastRatio(color(text), over(color(ground), color(under)))
        if (ratio < 4.5) {
          weak.push(`${scheme} ${name} ${ratio.toFixed(2)}`)
        }
      }
      for (const under of [p.bg, p.bg2, p.card]) {
        for (const name of [
          'fg',
          'mute',
          'faint',
          'ice',
          'amber',
          'red',
          'rose',
          'green'
        ] as const) {
          check(`${name} on ${under}`, p[name], under)
        }
        check(`amber on its wash on ${under}`, p.amber, p.amberSoft, under)
        check(`red on its wash on ${under}`, p.red, p.redSoft, under)
        check(`ice on its wash on ${under}`, p.ice, p.iceSoft, under)
        for (const name of ['fg', 'mute'] as const) {
          check(`${name} on soft2 on ${under}`, p[name], p.soft2, under)
        }
      }
      for (const under of [overview.bg, overview.surface]) {
        for (const tone of [...Object.values(overview.status), ...overview.marks]) {
          check(`overview ${tone.fg} on ${under}`, tone.fg, tone.soft, under)
        }
      }
      check('ink on ice', p.ink, p.ice)
      check('ink on amber', p.amberInk, p.amber)
      check('ink on red', p.redInk, p.red)
      for (const tone of [
        'move',
        'approve',
        'chat',
        'report',
        'slack',
        'clickup',
        'gmail'
      ] as const) {
        const badge = hqpBadgeColors(scheme, tone)
        check(`badge ${tone}`, badge.fg, badge.fill)
      }
      for (const tone of ['gitlab', 'router', 'bg', 'working', 'waits', 'done'] as const) {
        const badge = hqpBadgeColors(scheme, tone)
        check(`badge ${tone}`, badge.fg, badge.fill)
      }
    }
    expect(weak).toEqual([])
  })
})
