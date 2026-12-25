import { describe, expect, it } from 'vitest'
import { getRepoMainWorktreeId } from '../../shared/worktree/id'
import { hqIntakeLaunchMark } from './hq-intake-light-launch'

const repos = [
  { id: 'hq', path: '/me/hq' },
  { id: 'shop', path: '/me/shop' }
] as never[]
const [hq, shop] = repos.map((repo) => getRepoMainWorktreeId(repo))
const store = (settings: object) =>
  ({ getSettings: () => settings, getRepos: () => repos }) as never

describe('hqIntakeLaunchMark (hq-intake-light)', () => {
  it('marks only a chat in the HQ workspace while the switch is on', () => {
    const on = store({ hqPath: '/me/hq', hqIntakeStart: 'light' })
    expect(hqIntakeLaunchMark(on, hq!)).toEqual({ orcaIntakeChat: '1' })
    expect(hqIntakeLaunchMark(on, shop!)).toBeUndefined()
    expect(hqIntakeLaunchMark(store({ hqPath: '/me/hq' }), hq!)).toBeUndefined()
    expect(hqIntakeLaunchMark(store({ hqIntakeStart: 'light' }), hq!)).toBeUndefined()
  })
})
