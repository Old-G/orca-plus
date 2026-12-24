// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OgeWhy } from '../../../../../shared/oge-answer'
import { useAppStore } from '@/store'
import { HqPlusOgeWhy, HqPlusRouterEngine } from './HqPlusRouterEngine'

let why: OgeWhy | null
let bell: (() => void) | null
const engine = (hqRouterEngine?: 'orca' | 'oge'): void =>
  useAppStore.setState({ settings: { hqRouterEngine } as never })
const setRouterEngine = vi.fn(async (next: 'orca' | 'oge') => engine(next))

beforeEach(() => {
  why = null
  bell = null
  setRouterEngine.mockClear()
  Reflect.set(window, 'api', {
    runtime: { call: async () => ({ ok: true, result: { hints: {}, why } }) },
    pulseBell: {
      setRouterEngine,
      onChanged: (listener: () => void) => {
        bell = listener
        return () => {
          bell = null
        }
      }
    }
  })
  engine()
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

const pressed = (): (string | null)[] =>
  screen
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent)
const press = (name: string): Promise<void> =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })))
const line = (): string | null => screen.queryByRole('status')?.textContent ?? null
/** Main tells the window the cards changed. */
const says = (next: OgeWhy | null): Promise<void> =>
  act(async () => {
    why = next
    bell?.()
  })

it('the Router header switches Old and OGE, Old until picked', async () => {
  render(<HqPlusRouterEngine />)
  expect(pressed()).toEqual(['Old'])
  await press('OGE')
  expect(pressed()).toEqual(['OGE'])
  await press('Old')
  expect(pressed()).toEqual(['Old'])
  expect(setRouterEngine.mock.calls).toEqual([['oge'], ['orca']])
})

it('each reason for the old way has its own line', async () => {
  render(
    <>
      <HqPlusRouterEngine />
      <HqPlusOgeWhy />
    </>
  )
  await press('OGE')
  expect(line()).toBeNull()

  const lines: (string | null)[] = []
  for (const reason of ['no-file', 'stale', 'not-reading', 'old-format', 'broken'] as const) {
    await says(reason)
    lines.push(line())
  }
  expect(lines).toEqual([
    'Shown the old way: OGE is off or its answers are turned off',
    'Shown the old way: OGE stopped, its last answer is over 2 minutes old',
    'Shown the old way: OGE runs but has not read the new messages for over 2 minutes',
    'Shown the old way: OGE is an older version and has to be updated',
    'Shown the old way: OGE’s answer cannot be read'
  ])

  await press('Old')
  expect(line()).toBeNull()
  await press('OGE')
  await says(null)
  expect(line()).toBeNull()
})
