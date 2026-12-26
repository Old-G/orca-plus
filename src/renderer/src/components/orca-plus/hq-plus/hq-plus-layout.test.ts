import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('hq-plus layout', () => {
  beforeEach(() => {
    vi.resetModules()
    const store = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value)
      }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('HQ+ offers only Headquarters, Board and Map, and an old choice opens Board', async () => {
    const { HqPlusLayoutSwitch } = await import('./HqPlusLayoutSwitch')
    for (const saved of [null, 'current', 'work', 'metro', 'grid', 'board']) {
      vi.resetModules()
      if (saved) {
        window.localStorage.setItem('orca-plus.hq-plus-layout', saved)
      }
      const { hqPlusLayout } = await import('./hq-plus-layout')
      expect([saved, hqPlusLayout()]).toEqual([saved, 'board'])
    }
    const html = renderToStaticMarkup(
      createElement(HqPlusLayoutSwitch, { layout: 'board', onLayout: () => {} })
    )
    const names = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([, inside]) =>
      inside.replace(/<[^>]*>/g, '')
    )
    expect(names).toEqual(['Headquarters', 'Feed', 'Map'])
  })

  it('keeps Headquarters and Map across a restart', async () => {
    for (const kept of ['headquarters', 'map'] as const) {
      const first = await import('./hq-plus-layout')
      first.setHqPlusLayout(kept)
      vi.resetModules()
      const second = await import('./hq-plus-layout')
      expect(second.hqPlusLayout()).toBe(kept)
    }
  })

  it('a request to show Approve is not left under Progress', async () => {
    const KEY = 'orca-plus.hq-plus-tree-mode'
    window.localStorage.setItem(KEY, 'progress')
    const { revealBoard } = await import('./hq-plus-layout')
    revealBoard(['approve'])
    expect(window.localStorage.getItem(KEY)).toBe('chats')
  })

  it('a saved Graph or River leaves neither a tab nor a way back to it', async () => {
    const { parseHqPlusViewState } = await import('./hq-plus-view-state')
    for (const old of ['graph', 'river']) {
      const state = parseHqPlusViewState({ tab: old, pickedFrom: old })
      expect(state.tab).toBe('session')
      expect(state).not.toHaveProperty('pickedFrom')
    }
  })
})
