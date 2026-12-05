import { describe, expect, it } from 'vitest'
import {
  hqAutonomyFor,
  hqCodexFixLevelFor,
  parseHqAutonomy,
  parseHqRemoteNoApprove
} from './hq-autonomy'

describe('HQ autonomy levels', () => {
  it('reads the default and per-project levels, ignoring comments', () => {
    const config = parseHqAutonomy(
      [
        '# How far an agent may go',
        'default: 1',
        'projects:',
        '  billing: 0   # n8n flows live on prod',
        '  "orca-custom": 2',
        '  # strata: 3'
      ].join('\n')
    )
    expect(config).toEqual({
      defaultLevel: 1,
      codexFixLevel: null,
      projects: { billing: 0, 'orca-custom': 2 },
      unreadableProjects: []
    })
    expect(hqAutonomyFor(config, 'billing')).toBe(0)
    expect(hqAutonomyFor(config, 'acme-api')).toBe(1)
  })

  it('falls back to 1 without a file and never grants a level it cannot read', () => {
    expect(parseHqAutonomy(null)).toEqual({
      defaultLevel: 1,
      codexFixLevel: null,
      projects: {},
      unreadableProjects: []
    })
    const config = parseHqAutonomy(
      'default: 7\ncodex_fix: all\nprojects:\n  acme-pay: high\n  acme-api: 3'
    )
    expect(config).toEqual({
      defaultLevel: 1,
      codexFixLevel: null,
      projects: { 'acme-api': 3 },
      unreadableProjects: ['acme-pay']
    })
  })

  // 05.12, owner: «если Codex всё починил — сразу выкатывать»; a zone another person merges stays listed.
  it('gives a Codex fixing chat the codex_fix level unless the project has its own line', () => {
    const config = parseHqAutonomy(
      'default: 1\ncodex_fix: 3   # fixing chats ship\nprojects:\n  acme-hub: 2\n  kite: 0'
    )
    expect(config.codexFixLevel).toBe(3)
    expect(hqCodexFixLevelFor(config, 'acme-api')).toBe(3)
    expect(hqAutonomyFor(config, 'acme-api')).toBe(1)
    expect(hqCodexFixLevelFor(config, 'acme-hub')).toBe(2)
    expect(hqCodexFixLevelFor(config, 'kite')).toBe(0)
    expect(hqCodexFixLevelFor(parseHqAutonomy('default: 2'), 'acme-api')).toBe(2)
  })

  // Codex 05.12: «billing: 2x» was read as no line at all, and codex_fix gave billing level 3.
  it('keeps a project with an unreadable own line at the default for a fixing chat', () => {
    const config = parseHqAutonomy(
      'default: 1\ncodex_fix: 3\nprojects:\n  billing: 2x\n  payroll:\n  refunds: 2 x'
    )
    expect(config.unreadableProjects).toEqual(['billing', 'payroll', 'refunds'])
    expect(hqCodexFixLevelFor(config, 'billing')).toBe(1)
    expect(hqCodexFixLevelFor(config, 'payroll')).toBe(1)
    // Why 1: a file with a line it cannot read gives no fixing chat more than the default.
    expect(hqCodexFixLevelFor(config, 'acme-api')).toBe(1)
    // «billing : 2» is valid YAML: read it, header included.
    const spaced = parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects :\n  billing : 2')
    expect(hqCodexFixLevelFor(spaced, 'billing')).toBe(2)
  })

  it('withdraws codex_fix when it is set twice or a projects line cannot be read at all', () => {
    const twice = parseHqAutonomy('default: 1\ncodex_fix: 3\ncodex_fix: 1x')
    expect(twice.codexFixLevel).toBeNull()
    expect(hqCodexFixLevelFor(twice, 'acme-api')).toBe(1)
    const garbled = parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects:\n  - billing 2')
    expect(garbled.codexFixLevel).toBeNull()
    expect(hqCodexFixLevelFor(garbled, 'billing')).toBe(1)
    // Codex 05.12 round 5: valid YAML the line reader does not take must not drop the project's own line.
    const inline = parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects: { billing: 2 }')
    expect(hqCodexFixLevelFor(inline, 'billing')).toBe(1)
    expect(hqCodexFixLevelFor(inline, 'acme-api')).toBe(1)
  })

  it('reads project entries only under projects:', () => {
    expect(parseHqAutonomy('other:\n  acme-api: 3\ndefault: 0').projects).toEqual({})
  })
})

describe('HQ remote_no_approve', () => {
  it('reads hosts, containers, rm paths and mktemp from comma lists', () => {
    const text = [
      'default: 1',
      'projects:',
      '  acme-api: 3',
      'remote_no_approve:',
      '  hosts: myserver   # the deploy box',
      '  containers: [api-check, "*-shadow"]',
      '  rm_paths: ~/shadow_*, /tmp/*',
      '  mktemp: yes',
      '  container_rm_paths: agent-app:/app/e2e_*.py, agent-app:/app/deep_probe.py',
      'other: 1'
    ].join('\n')
    expect(parseHqRemoteNoApprove(text)).toEqual({
      hosts: ['myserver'],
      containers: ['api-check', '*-shadow'],
      rmPaths: ['~/shadow_*', '/tmp/*'],
      containerRmPaths: ['agent-app:/app/e2e_*.py', 'agent-app:/app/deep_probe.py'],
      mktemp: true
    })
    expect(parseHqAutonomy(text).projects).toEqual({ 'acme-api': 3 })
  })

  it('passes nothing without the block or when it is commented out', () => {
    const none = { hosts: [], containers: [], rmPaths: [], containerRmPaths: [], mktemp: false }
    expect(parseHqRemoteNoApprove(null)).toEqual(none)
    expect(parseHqRemoteNoApprove('remote_no_approve:\n  # hosts: myserver')).toEqual(none)
    expect(parseHqRemoteNoApprove('projects:\n  hosts: myserver')).toEqual(none)
  })
})
