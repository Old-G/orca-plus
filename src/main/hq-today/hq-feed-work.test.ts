import { describe, expect, it } from 'vitest'
import type { OutgoingSentContext } from '../../shared/outgoing-approval/outgoing-sent-context'
import { agentFinishedBellItem } from '../../shared/pulse-bell'
import type { PulseDecision, PulseDraft, PulseInboxItem } from '../../shared/pulse-types'
import {
  HQ_FEED_COMMITS_FULL_READ_MS,
  commitFeedItems,
  createHqFeedCommitReader,
  readHqFeedCommits,
  sentFeedItems,
  sessionFeedItems
} from './hq-feed-work'

const NOW = Date.parse('2026-10-17T12:00:00Z')

const EMPTY_CONTEXT: OutgoingSentContext = {
  service: null,
  operation: null,
  targetName: null,
  targetId: null,
  threadTs: null,
  replyingTo: null,
  chatName: null,
  agentSessionId: null,
  worktreeId: null,
  project: null,
  head: null,
  taskId: null,
  taskUrl: null,
  taskName: null,
  ref: null,
  footer: null,
  movedTo: null
}

const decision = (over: Partial<PulseDecision>): PulseDecision => ({
  id: 'd1',
  kind: 'approval',
  title: 'Slack · send message',
  body: 'Петя, MR готов',
  outcome: 'approved',
  project: null,
  personId: null,
  draftId: 'r1',
  source: 'outgoing-approval',
  decidedAt: NOW,
  mirroredPath: null,
  sentContext: null,
  ...over
})

const draft = (over: Partial<PulseDraft>): PulseDraft => ({
  id: 'r1',
  kind: 'message',
  target: 'D1',
  title: null,
  body: 'Петя, MR готов',
  project: null,
  personId: null,
  source: 'outgoing-approval',
  sourceRef: null,
  fingerprint: null,
  status: 'sent',
  createdAt: NOW,
  updatedAt: NOW,
  ...over
})

describe('hq feed work items', () => {
  it('reads commits per project, skipping a project git cannot read and bookkeeping commits', async () => {
    const commits = await readHqFeedCommits(
      [
        { path: '/a', name: 'orca' },
        { path: '/b', name: 'broken' }
      ],
      async (cwd) => {
        if (cwd === '/b') {
          throw new Error('not a git repo')
        }
        return [
          'h1\x1f1760700000\x1fOwner\x1fcustom(feed): posts in Russian',
          'h2\x1f1760700100\x1fOwner\x1ffixup! custom(feed): posts',
          ''
        ].join('\n')
      }
    )
    expect(commits.map((commit) => commit.hash)).toEqual(['h1', 'h2'])
    expect(commits[0]).toMatchObject({ project: 'orca', at: 1_760_700_000_000 })
    expect(commitFeedItems(commits).map((item) => item.id)).toEqual(['commit:h1'])
  })

  it('runs git log only for repos whose branches moved, and every repo once an hour', async () => {
    const logged: string[] = []
    const stamps = new Map<string, string | null>([
      ['/a', 'a1'],
      ['/b', 'b1'],
      ['/c', null]
    ])
    let now = NOW
    let failB = false
    const read = createHqFeedCommitReader({
      log: async (cwd) => {
        logged.push(cwd)
        if (cwd === '/b' && failB) {
          throw new Error('index.lock')
        }
        return `h${cwd}\x1f1760700000\x1fOwner\x1fwork in ${cwd}\n`
      },
      refsStamp: async (cwd) => stamps.get(cwd) ?? null,
      now: () => now
    })
    const projects = [
      { path: '/a', name: 'a' },
      { path: '/b', name: 'b' },
      { path: '/c', name: 'c' }
    ]
    expect((await read(projects)).map((commit) => commit.project)).toEqual(['a', 'b', 'c'])
    now += 5 * 60_000
    logged.length = 0
    // Unchanged refs cost no git run but keep their commits, in project order; a repo whose
    // stamp cannot be read is read as before.
    expect((await read(projects)).map((commit) => commit.project)).toEqual(['a', 'b', 'c'])
    expect(logged).toEqual(['/c'])
    stamps.set('/a', 'a2')
    stamps.set('/b', 'b2')
    failB = true
    logged.length = 0
    expect((await read(projects)).map((commit) => commit.project)).toEqual(['a', 'c'])
    expect(logged).toEqual(['/a', '/b', '/c'])
    // A failed read is tried again on the next pass, not skipped for the hour.
    failB = false
    logged.length = 0
    await read(projects)
    expect(logged).toEqual(['/b', '/c'])
    now += HQ_FEED_COMMITS_FULL_READ_MS
    logged.length = 0
    await read(projects)
    expect(logged).toEqual(['/a', '/b', '/c'])
  })

  it('keeps a commit two checkouts share under the later project when only the first moved', async () => {
    const stamps = new Map([
      ['/main', 'm1'],
      ['/wt', 'w1']
    ])
    const read = createHqFeedCommitReader({
      log: async (cwd) =>
        `shared\x1f1760700000\x1fOwner\x1fshared work\n${
          stamps.get(cwd) === 'm2' ? 'new\x1f1760700100\x1fOwner\x1fnew work\n' : ''
        }`,
      refsStamp: async (cwd) => stamps.get(cwd) ?? null,
      now: () => NOW
    })
    const projects = [
      { path: '/main', name: 'main' },
      { path: '/wt', name: 'wt' }
    ]
    await read(projects)
    stamps.set('/main', 'm2')
    const rows = await read(projects)
    expect(rows.filter((commit) => commit.hash === 'shared').map((c) => c.project)).toEqual([
      'main',
      'wt'
    ])
    expect(rows.map((commit) => commit.hash)).toContain('new')
  })

  it('turns a finished session with something to say into a row, and skips a bare «ok»', () => {
    const finished = (said: string, id: string): PulseInboxItem => {
      const input = agentFinishedBellItem({
        paneKey: `tab-${id}:0`,
        worktreeId: 'w1',
        agentLabel: 'Claude',
        place: 'orca-custom / custom',
        sessionTitle: 'Лента v2',
        lastMessage: said
      })
      return {
        id,
        kind: input.kind,
        title: input.title,
        body: input.body ?? null,
        urgency: 'normal',
        refKind: input.refKind ?? null,
        refId: input.refId ?? null,
        actions: [],
        dedupeKey: null,
        createdAt: NOW,
        readAt: null,
        doneAt: null,
        doneAction: null
      }
    }
    const rows = sessionFeedItems([
      finished('Готово: лента показывает коммиты и сессии, тесты зелёные, закоммичено.', 'i1'),
      finished('ok', 'i2')
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'session:i1',
      kind: 'session',
      title: 'Лента v2',
      project: 'orca-custom',
      person: 'Claude'
    })
  })

  it('keeps only messages to people that went out', () => {
    const rows = sentFeedItems(
      [
        decision({
          sentContext: {
            ...EMPTY_CONTEXT,
            service: 'Slack',
            targetName: 'DM with Петя',
            project: 'orca-custom'
          }
        }),
        decision({ id: 'd2', draftId: 'r2' }),
        decision({ id: 'd3', draftId: 'r3' }),
        decision({ id: 'd4', draftId: 'r4', outcome: 'rejected' }),
        decision({ id: 'd5', draftId: null })
      ],
      [
        draft({}),
        draft({ id: 'r2', kind: 'other' }),
        draft({ id: 'r3', status: 'failed' }),
        draft({ id: 'r4' })
      ]
    )
    expect(rows.map((row) => row.id)).toEqual(['orca:d1'])
    expect(rows[0]).toMatchObject({
      title: 'Slack → DM with Петя',
      body: 'Петя, MR готов',
      project: 'orca-custom'
    })
  })
})
