import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import '../../orchestration/db/contract-constants'
import '../../orchestration/db/messages/mailbox-routing-page'
import '../../orchestration/db/dispatch-row-writer'
import '../../orchestration/db/attempt-outcome-projection'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createHqThreads, provideHqThreads } from '../../../hq-journal/hq-journal-threads'
import { PulseDb } from '../../../orca-plus/pulse/pulse-db'
import { OrcaRuntimeService } from '../../orca-runtime'
import { readRuntimeMetadata } from '../server/runtime-metadata'
import { OrcaRuntimeRpcServer } from '../server/runtime-rpc'
import { sendRequest } from '../server/runtime-rpc-test-harness'
import { STATUS_METHODS } from './host-management/status'
import { HQ_JOURNAL_METHODS } from './hq-journal'

const cleanup: (() => unknown)[] = []

afterEach(async () => {
  provideHqThreads(null)
  for (const step of cleanup.splice(0).toReversed()) {
    await step()
  }
})

// Why: an external client sends exact only where status.get names it; a dropped exact reaches a successor chat.
it('a host naming chat.send.exact delivers an exact, revive send to the named chat after its handoff', async () => {
  const db = new PulseDb(':memory:')
  cleanup.push(() => db.close())
  const open = new Set(['claude_old', 'claude_new'])
  const delivered: string[] = []
  let clock = 1_000_000
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-chat-send-exact-'))
  cleanup.push(() => rmSync(userDataPath, { recursive: true, force: true }))
  const runtime = new OrcaRuntimeService()
  const methods = [...STATUS_METHODS, ...HQ_JOURNAL_METHODS]
  const server = new OrcaRuntimeRpcServer({ runtime, methods, userDataPath })
  await server.start()
  cleanup.push(() => server.stop())
  const { authToken, transports } = readRuntimeMetadata(userDataPath)!
  const call = (method: string, params?: Record<string, unknown>) =>
    sendRequest(transports[0]!.endpoint, { id: method, authToken, method, params })
  const named = { result: { capabilities: expect.arrayContaining(['chat.send.exact']) } }

  const before = await call('status.get')
  expect(before).toMatchObject({ ok: true, result: { capabilities: expect.any(Array) } })
  expect(before).not.toMatchObject(named)
  const threads = createHqThreads({
    enabled: () => true,
    scope: async (caller) => ({
      kind: 'room',
      room: 'acme',
      project: 'acme-api',
      sessionId: caller.sessionId ?? null,
      worktreeId: 'r-api::/w/api'
    }),
    pulse: {
      record: (inputs) => db.recordJournal(inputs),
      list: (query) => db.listJournal(query),
      getSession: (id) => db.getSession(id),
      noteSessions: (inputs) => db.noteSessions(inputs),
      listSessionsByAddress: (address) => db.listSessionsByAddress(address),
      getEntry: (id) => db.getJournalEntry(id),
      listPeople: () => db.listPeople(),
      upsertPerson: (input) => db.upsertPerson(input),
      linkChat: (input) => db.chats.link(input),
      roleOf: (id) => db.chats.roleOf(id),
      setRole: (input) => db.chats.setRole(input),
      deliverySession: (id) => db.chats.deliverySession(id),
      liveSessionOf: (id) => db.chats.liveSessionOf(id)
    },
    sessionName: () => null,
    sessionWorkspace: () => 'r-api::/w/api',
    deliver: async (sessionId) => open.has(sessionId) && delivered.push(sessionId) > 0,
    reopen: (sessionId) => open.add(sessionId).has(sessionId),
    wait: async () => {},
    now: () => (clock += 1_000)
  })
  provideHqThreads(threads)
  expect(await call('status.get')).toMatchObject(named)

  await threads.report({ sessionId: 'claude_old' }, { done: 'Asked for permission' })
  threads.handoff('claude_old', 'claude_new')
  open.delete('claude_old')
  const sent = await call('chat.send', {
    address: 'claude_old',
    text: 'Approved',
    exact: true,
    onClosed: 'revive'
  })
  expect(sent).toMatchObject({ ok: true, result: { sessionId: 'claude_old', reopened: true } })
  expect(delivered).toEqual(['claude_old'])
})
