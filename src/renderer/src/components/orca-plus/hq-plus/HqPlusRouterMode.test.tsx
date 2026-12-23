// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { hqRouterModeUpdate, type HqRouterMode } from '../../../../../shared/hq-router-mode'
import { useAppStore } from '@/store'
import { HqPlusRouterMode } from './HqPlusRouterMode'

afterEach(cleanup)

const pressed = (): (string | null)[] =>
  screen
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent)

const store = (mode: HqRouterMode | undefined): void => {
  const settings = { ...(mode ? hqRouterModeUpdate({}, mode, 1) : {}) }
  useAppStore.setState({ settings: settings as never })
}

it('the Router header switches Auto and Manual', async () => {
  const setRouterMode = vi.fn(async (mode: HqRouterMode) => store(mode))
  ;(window as unknown as { api: unknown }).api = { pulseBell: { setRouterMode } }
  store(undefined)
  render(<HqPlusRouterMode />)
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'Auto',
    'Manual'
  ])
  expect(pressed()).toEqual(['Auto'])

  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Manual' })))
  expect(pressed()).toEqual(['Manual'])
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Auto' })))
  expect(pressed()).toEqual(['Auto'])
  expect(setRouterMode.mock.calls).toEqual([['manual'], ['auto']])

  act(() => store('pause'))
  expect(pressed()).toEqual(['Manual'])
})
