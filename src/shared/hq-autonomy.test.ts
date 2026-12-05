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
      projects: { billing: 0, 'orca-custom': 2 },
      codexFix: { level: null, defaultLevel: 1, projects: { billing: 0, 'orca-custom': 2 } }
    })
    expect(hqAutonomyFor(config, 'billing')).toBe(0)
    expect(hqAutonomyFor(config, 'acme-api')).toBe(1)
  })

  it('falls back to 1 without a file and never grants a level it cannot read', () => {
    expect(parseHqAutonomy(null)).toEqual({
      defaultLevel: 1,
      projects: {},
      codexFix: null,
      codexFixCap: 1
    })
    const config = parseHqAutonomy('default: 7\nprojects:\n  acme-pay: high\n  acme-api: 3')
    expect(config).toEqual({
      defaultLevel: 1,
      projects: { 'acme-api': 3 },
      codexFix: null,
      codexFixCap: 1
    })
  })

  // 05.12, owner: «если Codex всё починил — сразу выкатывать»; a zone another person merges stays listed.
  it('gives a Codex fixing chat the codex_fix level unless the project has its own line', () => {
    const config = parseHqAutonomy(
      'default: 1\ncodex_fix: 3   # fixing chats ship\nprojects:\n  acme-hub: 2\n  kite: 0'
    )
    expect(hqCodexFixLevelFor(config, 'acme-api')).toBe(3)
    expect(hqAutonomyFor(config, 'acme-api')).toBe(1)
    expect(hqCodexFixLevelFor(config, 'acme-hub')).toBe(2)
    expect(hqCodexFixLevelFor(config, 'kite')).toBe(0)
    expect(hqCodexFixLevelFor(parseHqAutonomy('default: 2'), 'acme-api')).toBe(2)
    // Valid YAML the line reader skips still binds the fixing chat (Codex 05.12, rounds 4–6).
    const inline = parseHqAutonomy('default: 3\ncodex_fix: 0\nprojects: { billing: 1 }')
    expect(hqCodexFixLevelFor(inline, 'billing')).toBe(1)
    expect(hqCodexFixLevelFor(inline, 'acme-api')).toBe(0)
    const spaced = parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects :\n  billing : 2')
    expect(hqCodexFixLevelFor(spaced, 'billing')).toBe(2)
  })

  // Codex 05.12, rounds 2–6: a line one reader takes and the other does not must never grant more.
  it('gives a fixing chat no more than 1 when the file is not strictly valid', () => {
    const broken = [
      'default: 1\ncodex_fix: 3\nprojects:\n  billing: 2x',
      'default: 1\ncodex_fix: 3\nprojects:\n  payroll:',
      'default: 1\ncodex_fix: 3\ncodex_fix: 1x',
      'default: 1\ncodex_fix: 3\nprojects:\n  - billing 2',
      'default: 3\ncodex_fix: 3\nprojects:\n  billing: 2\n  refunds:\n    billing : 3'
    ]
    for (const text of broken) {
      const config = parseHqAutonomy(text)
      expect(config.codexFix).toBeNull()
      expect(hqCodexFixLevelFor(config, 'acme-api')).toBeLessThanOrEqual(1)
      expect(hqCodexFixLevelFor(config, 'billing')).toBeLessThanOrEqual(1)
    }
  })

  // Codex 05.12, round 7: YAML reads `0123` as 123; the project's own line must still hold.
  it('keeps project keys as written and refuses keys YAML would rename or merge', () => {
    const numeric = parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects:\n  0123: 0\n  true: 2')
    expect(hqCodexFixLevelFor(numeric, '0123')).toBe(0)
    expect(hqCodexFixLevelFor(numeric, 'true')).toBe(2)
    expect(hqCodexFixLevelFor(numeric, '123')).toBe(3)
    expect(hqCodexFixLevelFor(numeric, 'constructor')).toBe(3)
    const refused = [
      'default: 1\ncodex_fix: 3\nprojects:\n  0123: 0\n  "0123": 3',
      'default: 1\ncodex_fix: 3\nprojects:\n  billing: 03',
      'default: 1\ncodex_fix: "3"',
      '%YAML 1.1\n---\n<<: { codex_fix: 0 }\ndefault: 3'
    ]
    for (const text of refused) {
      expect(parseHqAutonomy(text).codexFix).toBeNull()
    }
  })

  // Codex 05.12, round 7: a typo elsewhere in the file must not lift `codex_fix: 0`.
  it('keeps fixing chats at 0 on a refused file when codex_fix asks for 0 or cannot be read', () => {
    const paused = parseHqAutonomy('default: 1\ncodex_fix: 0\nprojects:\n  billing: typo')
    expect(paused.codexFix).toBeNull()
    expect(hqCodexFixLevelFor(paused, 'acme-api')).toBe(0)
    const unreadable = parseHqAutonomy('default: 1\ncodex_fix: zero\nprojects:\n  billing: 1')
    expect(hqCodexFixLevelFor(unreadable, 'billing')).toBe(0)
    const shipping = parseHqAutonomy('default: 1\ncodex_fix: 3\nprojects:\n  billing: typo')
    expect(hqCodexFixLevelFor(shipping, 'acme-api')).toBe(1)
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
