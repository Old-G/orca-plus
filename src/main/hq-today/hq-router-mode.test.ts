import { afterEach, describe, expect, it } from 'vitest'
import { hqRouterModeUpdate, type HqRouterModeSettings } from '../../shared/hq-router-mode'
import {
  bindHqRouterMode,
  hqRouterByHand,
  hqRouterMaySend,
  hqAnswerMayForward,
  hqRouterMayForward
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

  it('a pause written by hand sends nothing and its cards wait as in Manual', () => {
    bindHqRouterMode(() => ({ hqRouterMode: 'pause' }))
    expect([hqRouterMaySend(), hqRouterMayForward(), hqRouterByHand()]).toEqual([
      false,
      false,
      true
    ])
  })

  it('the old off switch keeps answers going and routes nothing', () => {
    bindHqRouterMode(() => ({ hqRouter: 'off' }))
    expect([hqRouterMaySend(), hqRouterMayForward()]).toEqual([false, true])
  })

  it('an answer said in Manual but read in Auto stays with the owner', () => {
    bindHqRouterMode(() => ({ hqRouterMode: 'auto', hqRouterModeAt: 1_800_000_100_000 }))
    const read = 1_800_000_200_000
    expect(hqAnswerMayForward({ replyTs: '1800000050.000100', repliedAt: read })).toBe(false)
    expect(hqAnswerMayForward({ replyTs: '1800000150.000100', repliedAt: read })).toBe(true)
  })
})
