import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  openSessionSearchIndexFile,
  syntheticCandidate,
  syntheticSession,
  userMessages,
  type SessionSearchIndexFile
} from './session-search-index-test-fixture'
import { SessionSearchStore } from './session-search-store'

let index: SessionSearchIndexFile
let store: SessionSearchStore

beforeEach(async () => {
  index = await openSessionSearchIndexFile('ss-files-cwd-missing')
  store = new SessionSearchStore(index.path, () => {})
})

afterEach(async () => {
  store.close()
  await index.close()
})

function indexSession(path: string, agent: 'claude' | 'antigravity', cwd: string | null): void {
  const write = store.beginWrite(syntheticCandidate({ path }), 'replace', 0)!
  write.add(userMessages('hello', 1)[0]!)
  write.commit({
    session: syntheticSession({ agent, sessionId: path, filePath: path, cwd }),
    byteOffset: 4096,
    incomplete: false
  })
}

it('flags cwdMissing only for Antigravity rows whose session has no cwd', () => {
  indexSession('/ag-missing.jsonl', 'antigravity', null)
  indexSession('/ag-known.jsonl', 'antigravity', '/work')
  indexSession('/claude-missing.jsonl', 'claude', null)

  const byPath = new Map(store.files().map((row) => [row.path, row]))
  expect(byPath.get('/ag-missing.jsonl')?.cwdMissing).toBe(true)
  expect(byPath.get('/ag-known.jsonl')?.cwdMissing).toBe(false)
  // Only the Antigravity backfill reads the flag, so other agents skip the sessions lookup.
  expect(byPath.get('/claude-missing.jsonl')?.cwdMissing).toBe(false)
  expect(byPath.size).toBe(3)
})
