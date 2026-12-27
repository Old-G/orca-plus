import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ClaudeNetworkStopsSaved } from './claude-network-stops'
import { createClaudeNetworkStopsFile } from './claude-network-stops-file'

const dir = mkdtempSync(join(tmpdir(), 'network-stops-'))
const path = join(dir, 'stops.json')
afterEach(() => rmSync(path, { force: true }))

it('a damaged or foreign stops file never breaks the start', () => {
  const file = createClaudeNetworkStopsFile(path)
  expect(file.load()).toBeNull()
  const saved: ClaudeNetworkStopsSaved = {
    stops: [
      [
        'native-chat:a',
        {
          kind: 'native-chat',
          key: 'a',
          worktreeId: null,
          accountId: null,
          stoppedAt: 5,
          resetsAt: null
        }
      ]
    ],
    sentInRow: [['native-chat:a', 3]]
  }
  file.save(saved)
  expect(file.load()).toEqual(saved)
  writeFileSync(path, '{"stops":[null,["x"],["y",null]],"sentInRow":[["a","3"]]}')
  expect(file.load()).toEqual({ stops: [], sentInRow: [] })
  writeFileSync(path, '{"sto')
  expect(file.load()).toBeNull()
})
