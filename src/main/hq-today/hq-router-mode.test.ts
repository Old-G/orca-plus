import { afterEach, describe, expect, it } from 'vitest'
import { hqRouterModeUpdate, type HqRouterModeSettings } from '../../shared/hq-router-mode'
import {
  bindHqRouterMode,
  hqRouterByHand,
  hqRouterMaySend,
  hqRouterModeNow
} from './hq-router-mode'

afterEach(() => bindHqRouterMode(null))

describe('the router mode', () => {
  it('an unreadable router mode sends nothing', () => {
    bindHqRouterMode(() => {
      throw new Error('settings are gone')
    })
    expect(hqRouterMaySend()).toBe(false)
    bindHqRouterMode(() => JSON.parse('{"hqRouterMode":"later"}'))
    expect(hqRouterMaySend()).toBe(false)
    expect(hqRouterByHand(5)).toBe(true)
  })

  it('without a picked mode the old switch decides, a picked one outranks it', () => {
    bindHqRouterMode(() => ({}))
    expect(hqRouterMaySend()).toBe(true)
    bindHqRouterMode(() => ({ hqRouter: 'off' }))
    expect(hqRouterMaySend()).toBe(false)
    bindHqRouterMode(() => ({ hqRouter: 'off', hqRouterMode: 'auto' }))
    expect(hqRouterMaySend()).toBe(true)
  })

  it('what came in Manual stays by hand after Auto, a later message does not', () => {
    let saved: HqRouterModeSettings = {}
    bindHqRouterMode(() => saved)
    saved = hqRouterModeUpdate(saved, 'manual', 100)
    expect(hqRouterMaySend()).toBe(false)
    saved = hqRouterModeUpdate(saved, 'auto', 200)
    expect(hqRouterMaySend({ byHand: true })).toBe(false)
    expect([hqRouterByHand(150), hqRouterByHand(250)]).toEqual([true, false])
  })

  it('a second pause keeps the start of the one not read yet', () => {
    let saved = hqRouterModeUpdate({}, 'pause', 100)
    saved = hqRouterModeUpdate(saved, 'auto', 200)
    saved = hqRouterModeUpdate(saved, 'pause', 300)
    bindHqRouterMode(() => saved)
    expect(hqRouterModeNow()).toEqual({ mode: 'pause', at: 300, unreadSince: 100 })
  })
})
