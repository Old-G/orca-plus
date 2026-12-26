import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HqLedgerSignal } from '../../shared/hq-ledger'
import type { ClickUpComment, ClickUpTask } from '../../shared/clickup-types'
import type { HqJournalInput } from '../../shared/hq-journal'
import { startHqClickUpLedgerReader } from './hq-clickup-ledger-watch'
import { startHqClickUpMailWatch } from './hq-clickup-mail-watch'
import { startHqGitLabMrNotes } from './hq-gitlab-mr-notes'
import { startHqGitLabTodoReader } from './hq-gitlab-todo-watch'
import { hqReaderReports } from './hq-ledger-errors'
import { startHqMailLedgerReader } from './hq-mail-ledger-watch'
import { hqNetworkFailure, hqReaderPass, hqReadRetry } from './hq-reader-outage'
import { startHqSlackLedgerReader } from './hq-slack-ledger-watch'

// glab's own boxed error, as the router log caught it (T18).
const BOXED = `ERROR  \n          \n  Get "https://gitlab.com/api/v4/groups/acme-                                                                           \n  group/merge_requests?state=opened&scope=all&author_username=al                                         \n  ice&per_page=100&page=1": dial tcp: lookup gitlab.com: i/o timeout.`

/** glab 1.140's box: a wrapped line is padded to the width, the next one is indented by two. */
const boxed = (...lines: string[]): Error =>
  execError(
    `          \n   ERROR  \n          \n${lines.map((line) => `  ${line.padEnd(116)}\n`).join('')}\n`
  )
const GET = 'Get "https://gitlab.com/api/v4/groups/acme/merge_requests?state=opened&per_page=100":'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const MIN = 60_000
const execError = (stderr: string): Error => Object.assign(new Error(stderr), { stderr })
const httpError = (message: string, status: number): Error =>
  Object.assign(new Error(message), { status })
const blip = (): Error => new TypeError('fetch failed')

describe('what counts as a network failure', () => {
  it('takes the network’s words from glab, Node and Chromium', () => {
    for (const error of [
      execError(BOXED),
      execError(
        'Post "https://gitlab.com/oauth/token": dial tcp: lookup gitlab.com: no such host.'
      ),
      execError('net/http: TLS handshake timeout.'),
      execError('read tcp 10.0.0.1:1->10.0.0.2:443: read: connection reset by peer.'),
      execError('glab: rate limited by burst_traffic_per_user_free_plan, retry after 46s'),
      execError('glab: HTTP 429'),
      new Error('glab timed out.'),
      blip(),
      new Error('net::ERR_NAME_NOT_RESOLVED'),
      new Error('net::ERR_NETWORK_CHANGED'),
      new Error('net::ERR_CONNECTION_RESET'),
      new Error('net::ERR_CONNECTION_CLOSED'),
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      httpError('ClickUp request failed', 503),
      new Error('Slack request failed: http_502'),
      new Error('Gmail could not read 2 messages. Retrying.', { cause: blip() })
    ]) {
      expect(hqNetworkFailure(error), error.message).toBe(true)
    }
  })

  it('knows glab’s reason wherever its box wraps the line', () => {
    for (const reason of [
      'net/http: TLS handshake timeout.',
      'dial tcp: lookup gitlab.com: no such host.',
      'dial tcp 10.0.0.1:443: connect: connection refused.',
      'dial tcp 10.0.0.1:443: connect: network is unreachable.',
      'context deadline exceeded (Client.Timeout exceeded while awaiting headers).'
    ]) {
      const words = reason.split(' ')
      for (let cut = 0; cut <= words.length; cut++) {
        const error = boxed(`${GET} ${words.slice(0, cut).join(' ')}`, words.slice(cut).join(' '))
        expect(hqNetworkFailure(error), error.message).toBe(true)
      }
    }
    expect(
      hqNetworkFailure(
        execError('net/http: \x1b[1;97mTLS\x1b[m \x1b[1;97mhandshake\x1b[m\r\n  timeout.')
      )
    ).toBe(true)
  })

  it('reads the reason, not the request the error quotes', () => {
    for (const quoted of ['acme/eof', 'acme/http_502', 'acme?search=connection refused']) {
      const refusal = 'x509: certificate signed by unknown authority.'
      for (const error of [
        boxed(`Get "https://gitlab.com/api/v4/groups/${quoted}": ${refusal}`),
        boxed(`Get "https://gitlab.com/api/v4/groups/${quoted}`, `/merge_requests": ${refusal}`),
        Object.assign(new Error(`Command failed: glab api groups/${quoted}\n${refusal}`), {
          stderr: refusal
        })
      ]) {
        expect(hqNetworkFailure(error), error.message).toBe(false)
      }
    }
    expect(
      hqNetworkFailure(
        boxed(
          'Get "https://gitlab.com/api/v4/groups/http_403": net/http: TLS',
          'handshake timeout.'
        )
      )
    ).toBe(true)
  })

  it('leaves a refusal a refusal when the line wraps', () => {
    for (const status of [401, 403, 404]) {
      const error = boxed(`glab: connection refused by policy (HTTP`, `${status})`)
      expect(hqNetworkFailure(error), error.message).toBe(false)
    }
    expect(
      hqNetworkFailure(
        boxed('the OAuth2 session for "gitlab.com" has expired and cannot be', 'renewed')
      )
    ).toBe(false)
  })

  it('leaves refusals, dead sign-ins, broken answers and cancels alone', () => {
    for (const error of [
      execError('glab: 403 Forbidden (HTTP 403)'),
      execError('glab: 404 Group Not Found (HTTP 404)'),
      execError('ERROR the OAuth2 session for "gitlab.com" has expired and cannot be renewed'),
      new Error('Bad Request'),
      httpError('Gmail 403: rate limited, connection reset', 403),
      httpError('ClickUp rejected the API token.', 401),
      new SyntaxError('Unexpected end of JSON input'),
      new Error('spawn EBADF'),
      new DOMException('This operation was aborted', 'AbortError')
    ]) {
      expect(hqNetworkFailure(error), error.message).toBe(false)
    }
  })
})

describe('retrying one read', () => {
  it('waits out a blip, honours retry-after, never repeats a refusal', async () => {
    const waits: number[] = []
    const sleep = async (ms: number): Promise<void> => void waits.push(ms)
    const answers = [
      execError(BOXED),
      execError('glab: rate limited by burst_traffic_per_user_free_plan, retry after 46s')
    ]
    const read = vi.fn(async () => {
      const error = answers.shift()
      if (error) {
        throw error
      }
      return 'ok'
    })
    await expect(hqReadRetry(undefined, sleep)(read)()).resolves.toBe('ok')
    expect(waits).toEqual([2_000, 46_000])

    const refused = vi.fn(async () => {
      throw execError('glab: 403 Forbidden (HTTP 403)')
    })
    await expect(hqReadRetry(undefined, sleep)(refused)()).rejects.toThrow('403')
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it('honours a retry-after that glab wrapped', async () => {
    const waits: number[] = []
    const read = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(boxed('glab: rate limited by burst_traffic, retry', 'after 46s'))
      .mockResolvedValue('ok')
    await hqReadRetry(undefined, async (ms) => void waits.push(ms))(read)()
    expect(waits).toEqual([46_000])
  })

  it('stops waiting for the rest of a pass once the network is down', async () => {
    const waits: number[] = []
    const retry = hqReadRetry(undefined, async (ms) => void waits.push(ms))
    const read = vi.fn(async (_id: string) => {
      throw blip()
    })
    await expect(retry(read)('a')).rejects.toThrow('fetch failed')
    await expect(retry(read)('b')).rejects.toThrow('fetch failed')
    expect(waits).toEqual([2_000, 8_000])
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('does not repeat a read whose connection changed during the wait', async () => {
    let live = true
    const read = vi.fn(async () => {
      throw blip()
    })
    const retry = hqReadRetry(
      () => live,
      async () => {
        live = false
      }
    )
    await expect(retry(read)()).rejects.toThrow('fetch failed')
    expect(read).toHaveBeenCalledTimes(1)
  })
})

function reports(pollMs = 2 * MIN) {
  const lines: string[] = []
  const rows: HqJournalInput[] = []
  const clock = { now: NOW }
  const health = hqReaderReports({
    tag: 'test',
    what: 'Letters from people',
    pollMs,
    router: 'mail',
    record: (added) => rows.push(...added),
    write: (line) => lines.push(line.slice(25).trimEnd()),
    now: () => clock.now
  })
  const at = (minute: number, error?: Error): void => {
    clock.now = NOW + minute * MIN
    if (error) {
      health.failed(error)
    } else {
      health.passed()
    }
  }
  return { lines, rows, health, at }
}

describe('which failed passes are said', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('says nothing of a blip, one line of an outage and one of its end', () => {
    const { lines, rows, at } = reports()
    at(0, blip())
    at(2, blip())
    at(4)
    expect(lines).toEqual([])
    for (let minute = 10; minute <= 130; minute += 2) {
      at(minute, minute % 4 ? blip() : new Error('net::ERR_NETWORK_CHANGED'))
    }
    at(132)
    at(134)
    expect(lines).toEqual([
      'card mail - error: Letters from people not read: fetch failed',
      'card mail - recovered: Letters from people read again after 122 min'
    ])
    expect(rows.map((row) => row.body)).toEqual([
      'Found: Letters from people not read: fetch failed',
      'Found: Letters from people read again after 122 min'
    ])
  })

  it('counts the second pass of a five-minute reader, not two quick ones', () => {
    const { lines, at } = reports(5 * MIN)
    at(0, blip())
    at(0.5, blip())
    expect(lines).toEqual([])
    at(5, blip())
    expect(lines).toHaveLength(1)
  })

  it('takes failures on separate night wake-ups for separate blips', () => {
    const { lines, at } = reports()
    for (let hour = 0; hour < 8; hour++) {
      at(hour * 60, blip())
    }
    expect(lines).toEqual([])
  })

  it('says a refusal at once, the same one once an hour', () => {
    const { lines, at } = reports()
    at(0, new Error('Bad Request'))
    at(2, new Error('Bad Request'))
    at(61, new Error('Bad Request'))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/not read: Bad Request — Gmail sign-in expired/)
  })

  it('a pass cut off by a changed connection is neither a failure nor a success', async () => {
    const health = { failed: vi.fn(), passed: vi.fn() }
    await hqReaderPass(
      health,
      () => Promise.reject(blip()),
      () => true
    )
    await hqReaderPass(
      health,
      async () => {},
      () => true
    )
    expect(health.failed).not.toHaveBeenCalled()
    expect(health.passed).not.toHaveBeenCalled()
  })

  it('keeps the reason of a boxed glab error and drops its query', () => {
    const { lines, at } = reports()
    at(0, execError(BOXED))
    at(2, execError(BOXED))
    at(4, execError(BOXED))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('i/o timeout')
    expect(lines[0]).not.toMatch(/\n|author_username|per_page/)
  })
})

// Lost messages: what arrives while a reader's service is down must be read once it is back.
describe('messages of an outage', () => {
  const OUTAGE_FROM = NOW + 10 * MIN
  const OUTAGE_TO = NOW + 100 * MIN
  const SAID_AT = NOW + 12 * MIN
  const iso = (at: number): string => new Date(at).toISOString()

  /** The service: down during the outage, and it knows the message only once it was said. */
  const ask = async <T>(before: T, after: T): Promise<T> => {
    const now = Date.now()
    if (now >= OUTAGE_FROM && now < OUTAGE_TO) {
      throw blip()
    }
    return now >= SAID_AT ? after : before
  }

  const taken = (seen: string[]) => (signal: HqLedgerSignal) => {
    const added = !seen.includes(signal.ts)
    if (added) {
      seen.push(signal.ts)
    }
    return { conversationId: 'c1', step: 'new' as const, added, waitingIds: [] }
  }

  type Health = { failed: (error: unknown) => void; passed: () => void }
  const readers: [string, string, (health: Health, seen: string[]) => () => void][] = [
    [
      'letters',
      'm1',
      (health, seen) =>
        startHqMailLedgerReader(
          {
            enabled: () => true,
            owner: () => 'owner@acme.example',
            listRefs: (query) =>
              ask(
                [],
                query.startsWith('in:inbox') &&
                  Number(/after:(\d+)/.exec(query)?.[1]) * 1000 < SAID_AT
                  ? [{ id: 'm1', threadId: 't1' }]
                  : []
              ),
            getLetter: async () => ({
              id: 'm1',
              threadId: 't1',
              from: 'Ann Lee <ann@acme.example>',
              to: 'owner@acme.example',
              cc: '',
              subject: 'Contract',
              body: 'Can you sign it?',
              receivedAt: SAID_AT,
              listUnsubscribe: false,
              precedence: null,
              autoSubmitted: null
            }),
            ingest: taken(seen),
            lastDirection: () => null,
            guess: async () => null,
            setGuess: () => {},
            now: Date.now
          },
          health
        ).stop
    ],
    [
      'ClickUp mail',
      'task1',
      (health, seen) =>
        startHqClickUpMailWatch({
          enabled: () => true,
          generation: () => 1,
          listMailIds: (query) =>
            ask([], Number(/after:(\d+)/.exec(query)?.[1]) * 1000 < SAID_AT ? ['k1'] : []),
          getMail: async () => ({
            id: 'k1',
            from: 'notifications@tasks.clickup.com',
            subject: 'Review Auto-Hold Logic',
            body: 'Ann Lee mentioned you\nhttps://app.clickup.com/t/task1?comment=101&utm_field=comment',
            receivedAt: SAID_AT
          }),
          note: (ref) => void seen.push(ref),
          now: Date.now,
          health
        })
    ],
    [
      'ClickUp comments',
      'comment:c1',
      (health, seen) =>
        startHqClickUpLedgerReader(
          () => true,
          () => {
            const task = {
              id: 't1',
              customId: 'DEV-100',
              identifier: 'DEV-100',
              title: 'Shop export',
              url: 'https://app.clickup.com/t/t1',
              assignees: [{ id: 'u-owner', username: 'owner' }],
              updatedAt: SAID_AT,
              listId: 'l1',
              workspaceId: '123',
              description: ''
            } as unknown as ClickUpTask
            return {
              current: () => true,
              viewer: async () => ({ id: 'u-owner', username: 'owner', workspaceId: '123' }),
              listMyTasks: () => ask([], [task]),
              watchedTasks: () => [],
              getTask: async () => task,
              listComments: async () => [
                {
                  id: 'c1',
                  body: 'Which copy?',
                  author: { id: 'u-ann', username: 'Ann' },
                  createdAt: SAID_AT
                } as ClickUpComment
              ],
              listReplies: async () => [],
              ownAccounts: async () => new Set<string>(),
              projectForList: () => null,
              projectOfLinks: async () => null,
              ingest: taken(seen),
              now: Date.now
            }
          },
          health
        )
    ],
    [
      'GitLab MR comments',
      'note:100',
      (health, seen) =>
        startHqGitLabMrNotes(
          {
            enabled: () => true,
            listOpenMrs: () =>
              ask<unknown>(
                [],
                [
                  {
                    project_id: 11,
                    iid: 7,
                    title: 'Timeout in config',
                    web_url: 'https://gitlab.com/acme/app/-/merge_requests/7',
                    source_branch: 'feature/timeout',
                    updated_at: iso(SAID_AT)
                  }
                ]
              ),
            listNotes: async () => [
              {
                id: 100,
                body: 'Move the timeout to config',
                system: false,
                author: { username: 'bob', name: 'Bob' },
                created_at: iso(SAID_AT)
              }
            ],
            owner: async () => 'owner',
            bots: async () => [],
            projects: async () => ['app'],
            ingest: taken(seen),
            now: Date.now
          },
          health
        ).stop
    ],
    [
      'Slack',
      `${SAID_AT / 1000}.000100`,
      (health, seen) =>
        startHqSlackLedgerReader(
          {
            enabled: () => true,
            read: (run) =>
              run({
                owner: 'U0OWNER',
                name: async () => 'Ann',
                withOwner: (since) =>
                  ask(
                    [],
                    since < SAID_AT
                      ? [
                          {
                            channel: 'D1',
                            ts: `${SAID_AT / 1000}.000100`,
                            threadTs: null,
                            user: 'U_ANN',
                            text: 'hi',
                            rawText: 'hi',
                            permalink: null,
                            dm: true,
                            bot: false
                          }
                        ]
                      : []
                  )
              }),
            ingest: taken(seen),
            lastDirection: () => null,
            guess: async () => null,
            setGuess: () => {},
            now: Date.now
          },
          health
        ).stop
    ]
  ]

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each(readers)('%s: what was said during it is read after it', async (_name, id, start) => {
    const seen: string[] = []
    const lines: string[] = []
    const stop = start(
      hqReaderReports({
        tag: 'test',
        what: 'It',
        pollMs: 5 * MIN,
        router: 'mail',
        write: (line) => lines.push(line)
      }),
      seen
    )
    try {
      await vi.advanceTimersByTimeAsync(95 * MIN)
      expect(seen).toEqual([])
      expect(lines).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(15 * MIN)
      expect(new Set(seen)).toEqual(new Set([id]))
      expect(lines).toHaveLength(2)
      expect(lines[1]).toContain('It read again after')
    } finally {
      stop()
    }
  })

  it('GitLab to-dos: one made during it is read after it', async () => {
    const seen: string[] = []
    const stop = startHqGitLabTodoReader(
      {
        enabled: () => true,
        listPending: () =>
          ask<unknown>(
            [],
            [
              {
                id: 5,
                action_name: 'directly_addressed',
                target_type: 'MergeRequest',
                body: '@owner which branch?',
                created_at: iso(SAID_AT),
                author: { username: 'bob', name: 'Bob' },
                project: { path_with_namespace: 'acme/app' },
                target: {
                  iid: 7,
                  title: 'Timeout',
                  web_url: 'https://gitlab.com/acme/app/-/merge_requests/7',
                  author: { username: 'bob' }
                },
                target_url: 'https://gitlab.com/acme/app/-/merge_requests/7#note_9'
              }
            ]
          ),
        owner: async () => 'owner',
        bots: async () => [],
        projects: async () => [],
        ingest: taken(seen),
        lastDirection: () => null,
        openKeys: () => [],
        close: () => {},
        guess: async () => null,
        setGuess: () => {},
        chatOfBranch: async () => null,
        setChat: () => {},
        now: Date.now
      },
      { failed: () => {}, passed: () => {} }
    ).stop
    try {
      await vi.advanceTimersByTimeAsync(95 * MIN)
      expect(seen).toEqual([])
      await vi.advanceTimersByTimeAsync(15 * MIN)
      expect(seen).toHaveLength(1)
    } finally {
      stop()
    }
  })
})
