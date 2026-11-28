import { describe, expect, it } from 'vitest'

import { findCommandSpec, isCommandGroup } from '../arguments/args'
import { COMMAND_SPECS } from '../specs'
import { formatCommandHelp, formatGroupHelp, formatHelp } from './help'

describe('formatGroupHelp', () => {
  it('reaches every command, hidden ones included, from its group typed by name', () => {
    for (const spec of COMMAND_SPECS) {
      for (let depth = 1; depth < spec.path.length; depth++) {
        const group = spec.path.slice(0, depth)
        if (findCommandSpec(COMMAND_SPECS, group)) {
          continue
        }
        expect(isCommandGroup(COMMAND_SPECS, group), group.join(' ')).toBe(true)
      }
    }
    expect(formatGroupHelp(COMMAND_SPECS, ['bot', 'look-around'])).toContain('  set ')
    expect(formatGroupHelp(COMMAND_SPECS, ['bot'])).not.toContain('  look-around set ')
  })
})

describe('formatCommandHelp', () => {
  it("shows terminal wait's --for conditions on terminal wait only", () => {
    const withConditions = COMMAND_SPECS.filter((spec) =>
      formatCommandHelp(spec).includes('exit|tui-idle')
    ).map((spec) => spec.path.join(' '))
    expect(withConditions).toEqual(['terminal wait'])
  })

  it("shows worktree rm's --force removal text on worktree rm only", () => {
    const withRemovalText = COMMAND_SPECS.filter((spec) =>
      formatCommandHelp(spec).includes('does not force branch deletion')
    ).map((spec) => spec.path.join(' '))
    expect(withRemovalText).toEqual(['worktree rm'])
  })

  it.each([
    ['orchestration', 'send'],
    ['worktree', 'create'],
    ['worktree', 'rm'],
    ['agent', 'launch']
  ])('documents every %s %s option', (...path) => {
    const spec = findCommandSpec(COMMAND_SPECS, path)
    expect(spec).toBeDefined()
    const optionsBlock =
      formatCommandHelp(spec!).split('\n\nNotes:')[0]?.split('\nOptions:\n')[1] ?? ''
    const bareFlags = optionsBlock
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /^--[a-z0-9-]+$/.test(line))
    expect(bareFlags).toEqual([])
  })

  it('describes --force on every command that accepts it', () => {
    const bareForce = COMMAND_SPECS.filter((spec) => spec.allowedFlags.includes('force'))
      .filter((spec) =>
        formatCommandHelp(spec)
          .split('\n')
          .some((line) => line.trim() === '--force')
      )
      .map((spec) => spec.path.join(' '))
    expect(bareForce).toEqual([])
  })
})

// Custom build (pulse-next, C1)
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
