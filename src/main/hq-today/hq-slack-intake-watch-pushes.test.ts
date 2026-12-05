import { describe, expect, it, vi } from 'vitest'
import { emitSlackReactionPush } from '../slack/slack-reaction-push'
import type { Store } from '../persistence/loading-store/store'
import { hqMarkSightings } from './hq-intake-answers'
import { hqIntakeOwnerPushes } from './hq-slack-intake-watch'

vi.mock('../slack/slack-reader-token-store', () => ({
  getSlackReaderMetadata: () => ({ user: { id: 'UOWNER' } })
}))

describe('hqIntakeOwnerPushes and the 👾 timing (Codex P2 05.12)', () => {
  it('only a pushed 👾 gives the 👾 its reaction time; a pushed 🆕 does not overwrite it', () => {
    const store = { getSettings: () => ({ hqRouter: 'trial' }) } as unknown as Store
    const sightings = hqMarkSightings()
    const stop = hqIntakeOwnerPushes(store, undefined, sightings)(() => {})
    const key = 'hq-intake:C1:1795850000.000100'
    const base = { user: 'UOWNER', channel: 'C1', ts: '1795850000.000100' }
    emitSlackReactionPush({ ...base, reaction: 'space_invader', at: 100 })
    emitSlackReactionPush({ ...base, reaction: 'new', at: 500 })
    stop()
    expect(sightings.madeAfter(key)).toBe(100)
    const only = hqMarkSightings()
    const stop2 = hqIntakeOwnerPushes(store, undefined, only)(() => {})
    emitSlackReactionPush({ ...base, reaction: 'new', at: 500 })
    stop2()
    expect(only.exact(key)).toBe(false)
  })
})
