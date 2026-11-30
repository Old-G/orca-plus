import { describe, expect, it } from 'vitest'
import { HANDLER_GROUPS } from './handler-group-manifest'

// Why: a handler missing from its group's keys answers «Unknown command» in the shipped CLI (S4, hq board).
describe('handler group manifest', () => {
  it('lists every hq handler in the hq group keys', async () => {
    const group = HANDLER_GROUPS.find((g) => g.keys.includes('hq step'))
    expect(group).toBeDefined()
    const handlers = await group!.load()
    const missing = Object.keys(handlers).filter((key) => !group!.keys.includes(key))
    expect(missing).toEqual([])
  })
})
