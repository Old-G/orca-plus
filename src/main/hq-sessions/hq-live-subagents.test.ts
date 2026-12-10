// HX T1 (owner 10.12): which child work holds a chat open.
import { describe, expect, it } from 'vitest'
import { hqLiveSubagentCount, hqSubagentsHold, type HqChildWork } from './hq-live-subagents'

const child = (
  id: string,
  kind: HqChildWork['kind'],
  state: HqChildWork['state'],
  membership: HqChildWork['membership'] = 'live'
): HqChildWork => ({ id, kind, state, membership })

describe('hqLiveSubagentCount', () => {
  it('counts running subagents and workflows, not commands, monitors, finished or settled ones', () => {
    const views = [
      child('a', 'agent', 'working'),
      child('b', 'workflow', 'waiting'),
      child('c', 'agent', 'done'),
      child('d', 'command', 'working'),
      child('e', 'monitor', 'monitoring'),
      child('f', 'agent', 'working', 'settled')
    ]
    expect(hqLiveSubagentCount(views)).toBe(2)
    expect(hqLiveSubagentCount(undefined)).toBe(0)
  })

  it('says why the chat is held, or null', () => {
    expect(hqSubagentsHold('s', () => [child('a', 'agent', 'working')])).toBe(
      '1 subagent still running'
    )
    expect(hqSubagentsHold('s', () => undefined)).toBeNull()
  })
})
