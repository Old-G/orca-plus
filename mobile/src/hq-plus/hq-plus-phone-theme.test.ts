// @vitest-environment happy-dom

import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ StyleSheet: { create: (styles: unknown) => styles } }))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'light' }))
vi.mock('../hq/hq-operations', () => ({ hqSettingsRead: {} }))

import { takeHqpMacPalette } from './hq-plus-mac-palette-choice'
import { useHqpThemeVariables } from './hq-plus-phone-theme'

function Screen() {
  useHqpThemeVariables()
  return null
}
const look = () => {
  const root = document.documentElement
  return [
    root.classList.contains('light'),
    root.getAttribute('data-hqp-palette'),
    root.getAttribute('data-hqp-decor')
  ]
}

afterEach(() => takeHqpMacPalette(null))

it('a covered HQ+ keeps the look when the one above it closes, and the last one takes it away', () => {
  takeHqpMacPalette({ hqPlusPalette: 'graphite', hqPlusDecor: 'calm' })
  const screens: ReactTestRenderer[] = []
  act(() => {
    screens.push(create(createElement(Screen)), create(createElement(Screen)))
  })
  expect(look()).toEqual([true, 'graphite', 'calm'])
  act(() => screens[1].unmount())
  expect(look()).toEqual([true, 'graphite', 'calm'])
  act(() => screens[0].unmount())
  expect(look()).toEqual([false, null, null])
})
