import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { PulseCore } from '../orca-plus/pulse/pulse-core'
import { pulseChats } from '../orca-plus/pulse/pulse-chat-links'
import { pulseRouter } from '../orca-plus/pulse/pulse-router'
import { getSession } from '../orca-plus/pulse/pulse-sessions'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { projectLeadPlans } from './hq-project-lead-plans'

const table = ['| # | Task | Chat | Status |', '|---|---|---|---|', '| T1 | Old | — | DONE |']

it.each([
  ['an open row after a blank line', [...table, '', '| T2 | New | — | in work |'], true],
  ['only finished rows', [...table, '', '| T2 | New | — | DONE |'], false],
  ['no rows yet', [], true],
  ['a closed plan', ['Status: CLOSED', ...table, '', '| T2 | New | — | in work |'], false]
])('a plan with %s: its lead leads the project — %s', async (_name, lines, leads) => {
  const core = new PulseCore(':memory:')
  const hqPath = mkdtempSync(join(tmpdir(), 'lead-plans-'))
  try {
    mkdirSync(join(hqPath, 'runs'))
    writeFileSync(
      join(hqPath, 'runs', 'plan.md'),
      ['Lead chat: acme/lead (lead-1)', '', ...lines, ''].join('\n')
    )
    const runtime = {
      pulseChats: () => pulseChats(() => core),
      pulseRouter: () => pulseRouter(() => core),
      pulseGetSession: (id: string) => getSession(core, id),
      pulseLiveSessionOf: (id: string) => id
    } as unknown as OrcaRuntimeService
    const plans = await projectLeadPlans(runtime, hqPath, {
      repoId: 'r1',
      project: 'acme',
      room: 'work'
    })
    expect(plans.leadsProject('lead-1')).toBe(leads)
  } finally {
    core.close()
    rmSync(hqPath, { recursive: true, force: true })
  }
})
