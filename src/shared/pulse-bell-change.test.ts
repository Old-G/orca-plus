import { describe, expect, it } from 'vitest'
import { pulseBellChangeTouches, readPulseBellChange } from './pulse-bell-change'

describe('pulse bell change (P1c)', () => {
  it('reads what the bell sent and nothing else', () => {
    expect(readPulseBellChange({ entities: ['journal'] })).toEqual({ entities: ['journal'] })
    expect(readPulseBellChange({ entities: null })).toEqual({ entities: null })
    expect(readPulseBellChange(undefined)).toBeNull()
    expect(readPulseBellChange({ type: 'click' })).toBeNull()
    expect(readPulseBellChange({ entities: [1] })).toBeNull()
  })

  it('an unknown change or none concerns every reader; a known one only its readers', () => {
    expect(pulseBellChangeTouches(undefined, ['inbox'])).toBe(true)
    expect(pulseBellChangeTouches({ entities: null }, ['inbox'])).toBe(true)
    expect(pulseBellChangeTouches({ entities: ['journal'] }, ['inbox'])).toBe(false)
    expect(pulseBellChangeTouches({ entities: ['journal', 'inbox'] }, ['inbox'])).toBe(true)
    expect(pulseBellChangeTouches({ entities: [] }, ['inbox'])).toBe(false)
  })
})
