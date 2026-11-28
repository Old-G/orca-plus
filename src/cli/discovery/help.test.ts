// Custom build (pulse-next, C1)
import { describe, expect, it } from 'vitest'

import { findCommandSpec } from '../arguments/args'
import { COMMAND_SPECS } from '../specs'
import { formatCommandHelp, formatHelp } from './help'

describe('help of the custom commands', () => {
  const spec = (...path: string[]) => {
    const found = findCommandSpec(COMMAND_SPECS, path)
    expect(found, path.join(' ')).toBeDefined()
    return found!
  }

  it('describes the pulse flags as pulse, not as the terminal flags of the same name', () => {
    const help = formatCommandHelp(spec('pulse', 'wait', 'add'))
    expect(help).toContain('--next <text>')
    expect(help).toContain('on-them: you wait on someone')
    expect(help).not.toMatch(/tab title|up\|down|worktree removal/i)
    expect(formatCommandHelp(spec('pulse', 'wait', 'update'))).toContain('--next <text|none>')
  })

  it('does not tell an agent to report by hand every turn', () => {
    const help = formatCommandHelp(spec('hq', 'report'))
    expect(help).not.toContain('once at the end of every turn')
    expect(help).toContain('Stop hook')
  })

  it('lists hq, pulse and chat send in orca --help', () => {
    const root = formatHelp(COMMAND_SPECS, [])
    expect(root).toMatch(/pulse wait add\|update/)
    expect(root).toMatch(/hq report /)
    expect(root).toMatch(/chat send /)
  })
})
