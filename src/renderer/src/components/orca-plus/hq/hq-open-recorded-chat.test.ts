import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tryOpenHqHistoryEntry } from './hq-history-open'
import { openRecordedChat } from './hq-open-chat-or-lead-live'

vi.mock('./hq-history-open', () => ({ tryOpenHqHistoryEntry: vi.fn() }))

const answers: Record<string, unknown> = {}

beforeEach(() => {
  vi.mocked(tryOpenHqHistoryEntry).mockReset().mockResolvedValue('opened')
  answers['hq.sessions'] = { sessions: [] }
  vi.stubGlobal('window', {
    api: {
      runtime: {
        call: async ({ method }: { method: string }) => ({ ok: true, result: answers[method] })
      }
    }
  })
})
afterEach(() => vi.unstubAllGlobals())

it('opens a chat too old for the session list by the place in its own record', async () => {
  answers['hq.liveChat'] = { sessionId: null, open: [], worktreeId: 'repo-1::/work/acme' }
  expect(await openRecordedChat('old-chat')).toBe('chat')
  expect(vi.mocked(tryOpenHqHistoryEntry).mock.calls[0]?.[0]).toMatchObject({
    worktreeId: 'repo-1::/work/acme',
    sessionId: 'old-chat'
  })
})

it('says the chat did not open when nobody knows its place, an older host included', async () => {
  answers['hq.liveChat'] = { sessionId: null, open: [] }
  expect(await openRecordedChat('unknown-chat')).toBe('none')
  expect(tryOpenHqHistoryEntry).not.toHaveBeenCalled()
})
