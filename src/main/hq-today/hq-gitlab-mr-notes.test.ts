import { describe, expect, it } from 'vitest'
import type { HqLedgerSignal } from '../../shared/hq-ledger'
import {
  hqLedgerSignalOfMrNote,
  hqMrTitleTasks,
  parseHqGitLabMrNotes,
  runHqGitLabMrNotes,
  type HqGitLabMrNotesDeps
} from './hq-gitlab-mr-notes'

const NOW = Date.parse('2026-11-15T12:00:00Z')
const iso = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString()

const MR_ROW = {
  project_id: 11,
  iid: 7,
  title: 'DEV-18990: timeout in config',
  web_url: 'https://gitlab.com/acme/app/-/merge_requests/7',
  source_branch: 'feature/timeout',
  updated_at: iso(1)
}

function note(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 100,
    body: 'Move the timeout to config',
    system: false,
    author: { username: 'bob', name: 'Bob' },
    created_at: iso(2),
    ...over
  }
}

function deps(over: Partial<HqGitLabMrNotesDeps> & { notes?: unknown[] } = {}): {
  deps: HqGitLabMrNotesDeps
  ingested: HqLedgerSignal[]
  ifNone: [string, string][]
  noteCalls: number[]
} {
  const ingested: HqLedgerSignal[] = []
  const ifNone: [string, string][] = []
  const noteCalls: number[] = []
  const seen = new Set<string>()
  return {
    ingested,
    ifNone,
    noteCalls,
    deps: {
      enabled: () => true,
      listOpenMrs: async () => [MR_ROW],
      listNotes: async (_project, iid) => {
        noteCalls.push(iid)
        return over.notes ?? [note({})]
      },
      owner: async () => 'owner',
      bots: async () => ['acme-mcp'],
      projects: async () => ['app'],
      ingest: (signal) => {
        ingested.push(signal)
        const added = !seen.has(signal.ts)
        seen.add(signal.ts)
        return { conversationId: 'c1', step: 'new', added, waitingIds: [] }
      },
      chatOfBranch: async (project, branch) =>
        project === 'app' && branch === 'feature/timeout' ? 'chat-1' : null,
      setChatIfNone: (key, sessionId) => ifNone.push([key, sessionId]),
      now: () => NOW,
      ...over
    }
  }
}

describe('GitLab MR comments into the ledger (T14)', () => {
  it('puts a person’s comment on the owner’s MR in the ledger and gives the MR its chat', async () => {
    const run = deps()
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested).toHaveLength(1)
    expect(run.ingested[0]).toMatchObject({
      key: 'gitlab:acme/app!7',
      ts: 'note:100',
      author: 'Bob',
      authorId: 'bob',
      fromOwner: false,
      forOwner: true,
      project: 'app',
      reader: 'gitlab-mr-notes',
      link: 'https://gitlab.com/acme/app/-/merge_requests/7#note_100'
    })
    expect(run.ifNone).toEqual([
      ['gitlab:acme/app!7', 'chat-1'],
      ['clickup:DEV-18990', 'chat-1']
    ])
  })

  it('leaves out GitLab’s own lines, the owner’s account, bots and a comment that names the owner', async () => {
    const run = deps({
      notes: [
        note({ id: 1, system: true }),
        note({ id: 2, author: { username: 'owner', name: 'Owner' } }),
        note({ id: 3, author: { username: 'acme-mcp', name: 'Hub bot' } }),
        note({ id: 4, author: { username: 'project_12_bot_x', name: 'CI' } }),
        note({ id: 5, body: '@owner please look' })
      ]
    })
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested).toEqual([])
    // Why: the MR and its task still go with the branch's chat even when no comment came.
    expect(run.ifNone).toEqual([
      ['gitlab:acme/app!7', 'chat-1'],
      ['clickup:DEV-18990', 'chat-1']
    ])
  })

  it('keeps a diff comment’s file and line, and reads only MRs updated since the last pass', async () => {
    const run = deps({
      notes: [note({ id: 6, position: { new_path: 'src/a.ts', new_line: 42 } })]
    })
    const state = await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested[0]?.text).toBe('src/a.ts:42: Move the timeout to config')
    expect(run.noteCalls).toEqual([7])
    // Why: the MR was updated a minute before the first pass; the next pass an hour later skips it.
    const later = deps({ notes: [note({ id: 6 })], now: () => NOW + 60 * 60_000 })
    await runHqGitLabMrNotes(later.deps, { ...state, cursor: NOW + 30 * 60_000 })
    expect(later.noteCalls).toEqual([])
  })

  it('skips comments older than the window and sets no chat when no Orca chat works on the branch', async () => {
    const run = deps({
      notes: [note({ id: 7, created_at: iso(48 * 60) })],
      chatOfBranch: async () => null
    })
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested).toEqual([])
    const fresh = deps({ chatOfBranch: async () => null })
    await runHqGitLabMrNotes(fresh.deps, { cursor: 0 })
    expect(fresh.ingested).toHaveLength(1)
    expect(fresh.ifNone).toEqual([])
  })

  it('reads the other MRs when one cannot be read, and says which', async () => {
    const warned: string[] = []
    const run = deps({
      listOpenMrs: async () => [{ ...MR_ROW, iid: 8 }, MR_ROW],
      listNotes: async (_project, iid) => {
        if (iid === 8) {
          throw new Error('404 Not found')
        }
        return [note({})]
      },
      warn: (message, detail) => warned.push(`${message} | ${detail}`)
    })
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested.map((signal) => signal.ts)).toEqual(['note:100'])
    expect(warned).toEqual(['GitLab MR comments not read for 1 MR(s) | acme/app!8: 404 Not found'])
  })

  it('asks for a branch’s chat again after a failed lookup', async () => {
    let calls = 0
    const run = deps({
      chatOfBranch: async () => {
        calls += 1
        if (calls === 1) {
          throw new Error('busy')
        }
        return 'chat-1'
      }
    })
    const state = await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ifNone).toEqual([])
    await runHqGitLabMrNotes(run.deps, state)
    expect(run.ifNone[0]).toEqual(['gitlab:acme/app!7', 'chat-1'])
  })

  it('deduplicates page boundaries and never closes a conversation on partial MR data', async () => {
    const closed: string[] = []
    const run = deps({
      listOpenMrs: async () => [MR_ROW, MR_ROW, { error: 'unavailable' }],
      listNotes: async (_project, _iid, _size, page) =>
        page === 1
          ? Array.from({ length: 50 }, (_, id) => note({ id: id + 1 }))
          : [note({ id: 50 }), note({ id: 51 })],
      openKeys: () => ['gitlab:acme/app!8'],
      close: (key) => {
        closed.push(key)
      }
    })
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested).toHaveLength(51)
    expect(new Set(run.ingested.map((row) => row.ts)).size).toBe(51)
    expect(closed).toEqual([])
  })

  it('throws on an answer that is not a list, so a failed read is reported, not taken as no comments', async () => {
    const run = deps({ listOpenMrs: async () => ({ message: '401 Unauthorized' }) })
    await expect(runHqGitLabMrNotes(run.deps, { cursor: 0 })).rejects.toThrow(/list of merge/)
    expect(() => parseHqGitLabMrNotes({ error: 'x' })).toThrow(/list of comments/)
  })
})

describe('pieces', () => {
  it('leaves out the review bot writing under a person’s account, by its marks; his own words pass (18.12)', async () => {
    const ann = { username: 'ann', name: 'Ann' }
    const run = deps({
      notes: [
        note({
          id: 11,
          author: ann,
          body: '🤖 AI Code Review · 2 new remarks.\n`ai-review-sha:b6da2c4c5a90d73d3351694f30c774961d8e284c`'
        }),
        note({
          id: 12,
          author: ann,
          position: { new_path: 'src/a.ts', new_line: 56 },
          body: '🟡 **Bug** retry() drops the last item.\n\nKeep it. `ai-key:a3ce0f8b50c85c49`'
        }),
        note({
          id: 13,
          author: ann,
          body: '🤖 Reply · Fixed in the next commit `ai-reply:4518432933`'
        }),
        note({
          id: 14,
          author: ann,
          body: '[shadow] Проверка «код ↔ Delta» (наблюдение)\n\n**Delta**'
        }),
        note({ id: 15, author: ann, body: 'Better move the timeout to config' }),
        note({
          id: 16,
          author: ann,
          body: '> 🤖 AI Code Review · …\n> `ai-review-sha:b6da2c4c5a90d73d`\n\nThe bot is wrong here, ai-review-sha:b6da2c4 is stale'
        })
      ]
    })
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    // Why 16 passes: a person quoting the bot, or naming its mark in plain words, is still a person.
    expect(run.ingested.map((signal) => signal.ts)).toEqual(['note:15', 'note:16'])
  })

  it('finds task ids in an MR title', () => {
    expect(hqMrTitleTasks('DEV-18990 + DEV-1: fix')).toEqual(['DEV-18990'])
    expect(hqMrTitleTasks('DEV-18990, OPS-42 and DEV-18990')).toEqual(['DEV-18990', 'OPS-42'])
    expect(hqMrTitleTasks('no task')).toEqual([])
  })

  it('does not take an e-mail or another name with the owner’s inside as naming him', () => {
    const mr = {
      projectId: 1,
      iid: 2,
      title: 't',
      url: 'https://gitlab.com/acme/app/-/merge_requests/2',
      repo: 'acme/app',
      sourceBranch: null,
      updatedAt: NOW
    }
    const base = {
      id: '1',
      system: false,
      authorName: 'Bob',
      authorUsername: 'bob',
      createdAt: NOW,
      place: null
    }
    const ctx = { owner: 'owner', bots: new Set<string>(), project: null }
    expect(hqLedgerSignalOfMrNote(mr, { ...base, body: 'ping @owner2' }, ctx)).not.toBeNull()
    expect(hqLedgerSignalOfMrNote(mr, { ...base, body: 'x@owner.io' }, ctx)).not.toBeNull()
    expect(hqLedgerSignalOfMrNote(mr, { ...base, body: 'cc @Owner.' }, ctx)).toBeNull()
  })

  it('reads a failed MR’s comments from where it failed once GitLab shows it again', async () => {
    let down = true
    const run = deps({
      listNotes: async () => {
        if (down) {
          throw new Error('502 Bad Gateway')
        }
        return [note({ id: 9, created_at: iso(2) })]
      },
      warn: () => {}
    })
    let state = await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(run.ingested).toEqual([])
    // Why: an hour of failed passes, then GitLab comes back; MR and comment are both older than the
    // ten-minute overlap of the last pass.
    for (const hour of [0.5, 1]) {
      state = await runHqGitLabMrNotes({ ...run.deps, now: () => NOW + hour * 60 * 60_000 }, state)
    }
    down = false
    await runHqGitLabMrNotes({ ...run.deps, now: () => NOW + 90 * 60_000 }, state)
    expect(run.ingested.map((signal) => signal.ts)).toEqual(['note:9'])
  })

  it('closes the comment card of an MR that is no longer open', async () => {
    const closed: string[] = []
    const run = deps({
      listOpenMrs: async () => [MR_ROW],
      openKeys: () => ['gitlab:acme/app!7', 'gitlab:acme/app!5'],
      close: (key) => closed.push(key)
    })
    await runHqGitLabMrNotes(run.deps, { cursor: 0 })
    expect(closed).toEqual(['gitlab:acme/app!5'])
  })

  // Codex 02.12 (P1): two chats in one worktree — the branch lookup only guesses which made the MR, and the
  // mechanical feed would send the review text straight into that guess.
  describe('mechanical forward picks the MR chat for sure or not at all', () => {
    const forwarding = (over: Partial<HqGitLabMrNotesDeps>) => {
      const sent: string[] = []
      const run = deps({
        mechanical: () => true,
        forward: async (chat) => {
          sent.push(chat)
        },
        ...over
      })
      return { run, sent }
    }

    it('does not forward when the branch has two chats and no chat holds the MR', async () => {
      const { run, sent } = forwarding({
        chatsOfBranch: async () => ['chat-b', 'chat-a']
      })
      await runHqGitLabMrNotes(run.deps, { cursor: 0 })
      expect(sent).toEqual([])
      expect(run.ifNone).toEqual([])
    })

    it('looks the branch up again before forwarding, past a cached single chat', async () => {
      const { run, sent } = forwarding({ chatsOfBranch: async () => ['chat-b', 'chat-a'] })
      const cached = new Map([['app\u0000feature/timeout', { chat: 'chat-a', at: NOW - 60_000 }]])
      await runHqGitLabMrNotes(run.deps, { cursor: 0, chats: cached })
      expect(sent).toEqual([])
    })

    it('forwards to the one chat of the branch', async () => {
      const { run, sent } = forwarding({ chatsOfBranch: async () => ['chat-a'] })
      await runHqGitLabMrNotes(run.deps, { cursor: 0 })
      expect(sent).toEqual(['chat-a'])
      expect(run.ifNone[0]).toEqual(['gitlab:acme/app!7', 'chat-a'])
    })
  })
})

// Owner 10.12: a comment on the owner's MR that no chat has → a «Where to?» card, fresh ones only.
describe('MR comment without a chat asks where to', () => {
  const asking = (over: Partial<HqGitLabMrNotesDeps> & { notes?: unknown[] }) => {
    const asked: string[] = []
    const sent: string[] = []
    const run = deps({
      mechanical: () => true,
      forward: async (chat) => {
        sent.push(chat)
      },
      askNoChat: async (_mr, comment) => {
        asked.push(String(comment.id))
      },
      ...over
    })
    return { run, asked, sent }
  }

  it('asks when no chat works on the branch, and forwards when one does', async () => {
    const none = asking({ chatOfBranch: async () => null, chatsOfBranch: async () => [] })
    await runHqGitLabMrNotes(none.run.deps, { cursor: 0 })
    expect(none.asked).toEqual(['100'])
    expect(none.sent).toEqual([])
    const one = asking({})
    await runHqGitLabMrNotes(one.run.deps, { cursor: 0 })
    expect(one.asked).toEqual([])
    expect(one.sent).toEqual(['chat-1'])
  })

  it('does not ask about a comment older than half a day', async () => {
    const old = asking({
      notes: [note({ id: 5, created_at: iso(13 * 60) })],
      chatOfBranch: async () => null,
      chatsOfBranch: async () => []
    })
    await runHqGitLabMrNotes(old.run.deps, { cursor: 0 })
    expect(old.asked).toEqual([])
  })
})
