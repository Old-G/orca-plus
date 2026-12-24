import { describe, expect, it } from 'vitest'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqLiveSession } from '../../../../../shared/hq-sessions'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatTree } from './hq-plus-chat-tree'
import {
  HQ_PLUS_WORK_CLOSED_HEADING,
  hqPlusMrOf,
  hqPlusStableRunOrder,
  hqPlusWorkView
} from './hq-plus-work-view'
import { hqPlusFirstLine } from '../../../../../shared/hq-work-topic'

const chat = (
  sessionId: string,
  group: HqChatItem['group'],
  at: number,
  project = 'acme'
): HqChatItem => {
  const tab: Tab = {
    id: structuredAgentSessionTabId(sessionId),
    entityId: sessionId,
    groupId: 'group-1',
    worktreeId: `wt-${project}`,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: sessionId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: at
  }
  return {
    kind: 'chat',
    tab,
    key: sessionId,
    group,
    displayState: 'idle',
    agentType: 'claude',
    card: null,
    repoId: `repo-${project}`,
    worktreeId: `wt-${project}`,
    projectName: project,
    worktreeName: 'main',
    hostKind: 'local',
    sortAt: at,
    placedAt: at
  } as HqChatItem
}

const links = (spawned: [child: string, parent: string][]): HqChatLinksResult => ({
  links: spawned.map(([sessionId, parentSessionId], index) => ({
    sessionId,
    parentSessionId,
    via: 'launch',
    at: index + 1
  })),
  continues: []
})

const session = (sessionId: string, at: number, tabOpen = false): HqLiveSession => ({
  sessionId,
  role: null,
  address: null,
  project: 'acme',
  workspace: 'room',
  worktreeId: null,
  name: sessionId,
  state: tabOpen ? 'done' : 'closed',
  midTurn: false,
  lastActivityAt: at,
  contextPct: null,
  ownerAt: null,
  onScreen: false,
  tabOpen
})

const DAY = 1_000

describe('HQ+ «Work» view', () => {
  const items = [
    chat('lead', 'done', 10, 'orca'),
    chat('brain', 'needs', 20, 'brain'),
    chat('brain-api', 'working', 30, 'api'),
    chat('agents', 'working', 40, 'agents'),
    chat('support', 'working', 50, 'support'),
    chat('support-sync', 'needs', 60, 'support'),
    chat('alone', 'needs', 70, 'orca'),
    chat('orphan', 'working', 80, 'hub'),
    chat('orphan-2', 'done', 90, 'hub')
  ]
  const facts = links([
    ['brain', 'lead'],
    ['brain-api', 'brain'],
    ['agents', 'lead'],
    ['support-sync', 'support'],
    ['orphan', 'closed-lead'],
    ['orphan-2', 'closed-lead']
  ])
  const view = hqPlusWorkView({
    tree: hqPlusChatTree(items, facts),
    links: facts,
    sessions: [
      session('closed-lead', 2 * DAY + 5),
      session('old-closed', DAY - 1),
      session('not-in-work', 2 * DAY + 9),
      session('lead', 2 * DAY + 9, true)
    ],
    since: DAY
  })
  const blocks = view.runs.map((run) => ({
    lead: run.lead?.key ?? `closed:${run.leadSession}`,
    rows: run.rows.map((row) => `${'  '.repeat(row.depth)}${row.item.key}`)
  }))

  // Custom build (hq-stable-chat-order, owner 25.11): blocks keep their place, newest work first.
  it('makes a block per lead, newest first, whatever the chats do', () => {
    expect(blocks).toEqual([
      { lead: 'closed:closed-lead', rows: ['orphan-2', 'orphan'] },
      { lead: 'support', rows: ['support', '  support-sync'] },
      { lead: 'lead', rows: ['lead', '  agents', '  brain', '    brain-api'] }
    ])
  })

  it('leaves a chat nobody started out of the blocks', () => {
    expect(view.runs.flatMap((run) => run.rows).some((row) => row.item.key === 'alone')).toBe(false)
  })

  it('puts the tree chats that wait on the owner on top, in the blocks order', () => {
    expect(view.needsYou.map((item) => item.key)).toEqual(['support-sync', 'brain'])
  })

  it('sums each block: chats, projects, working, needs you', () => {
    expect(view.runs.map((run) => run.counts)).toEqual([
      { chats: 2, projects: 1, working: 1, needsYou: 0 },
      { chats: 2, projects: 1, working: 1, needsYou: 1 },
      { chats: 4, projects: 4, working: 2, needsYou: 1 }
    ])
  })

  it('a closed chat with no links is listed', () => {
    expect(view.closedActiveToday.map((closed) => closed.sessionId)).toEqual([
      'not-in-work',
      'closed-lead'
    ])
  })

  it('a chat closed today that last spoke yesterday is listed', () => {
    const { closedActiveToday } = hqPlusWorkView({
      tree: [],
      links: null,
      sessions: [
        { ...session('spoke-yesterday', DAY - 1), closedAt: DAY + 7 },
        { ...session('closed-yesterday', DAY - 5), closedAt: DAY - 2 },
        { ...session('reopened', DAY - 1, true), closedAt: DAY + 8 },
        session('spoke-today', DAY + 3)
      ],
      since: DAY
    })
    expect(closedActiveToday.map((closed) => closed.sessionId)).toEqual([
      'spoke-yesterday',
      'spoke-today'
    ])
  })

  it('leaves out an open chat whose session was read before it opened', () => {
    const { closedActiveToday } = hqPlusWorkView({
      tree: [],
      links: null,
      sessions: [session('alone', DAY + 5)],
      since: DAY,
      open: [chat('alone', 'done', DAY + 5)]
    })
    expect(closedActiveToday).toEqual([])
  })

  it('a closed chat is listed once', () => {
    const facts = links([
      ['worker', 'closed-lead'],
      ['closed-lead', 'root']
    ])
    const closed = session('closed-lead', DAY + 5)
    const { closedActiveToday } = hqPlusWorkView({
      tree: [],
      links: facts,
      sessions: [closed, { ...closed, closedAt: DAY + 6 }],
      since: DAY
    })
    expect(closedActiveToday.map((row) => row.sessionId)).toEqual(['closed-lead'])
  })

  it('names that list by the activity it filters on, as the owner knows it', () => {
    expect(HQ_PLUS_WORK_CLOSED_HEADING).not.toMatch(/closed today/i)
    expect(HQ_PLUS_WORK_CLOSED_HEADING).toMatch(/active today/i)
  })

  it('keeps every chat a closed lead started in its block, a chat that started others too', () => {
    const tree = links([
      ['worker', 'gone-lead'],
      ['sub-lead', 'gone-lead'],
      ['sub-kid', 'sub-lead']
    ])
    const work = hqPlusWorkView({
      tree: hqPlusChatTree(
        [
          chat('worker', 'working', 10),
          chat('sub-lead', 'done', 20),
          chat('sub-kid', 'working', 30)
        ],
        tree
      ),
      links: tree,
      sessions: [],
      since: DAY
    })
    expect(
      work.runs.map((run) => ({
        lead: run.lead?.key ?? `closed:${run.leadSession}`,
        rows: run.rows.map((row) => `${'  '.repeat(row.depth)}${row.item.key}`)
      }))
    ).toEqual([{ lead: 'closed:gone-lead', rows: ['sub-lead', '  sub-kid', 'worker'] }])
  })
})

describe('HQ+ «Work» last report', () => {
  it('keeps the open root of a loop in the links as its lead (codex review 08.11)', () => {
    const loop = [chat('a', 'working', 10), chat('b', 'working', 20)]
    const loopLinks = links([
      ['a', 'b'],
      ['b', 'a']
    ])
    const view = hqPlusWorkView({
      tree: hqPlusChatTree(loop, loopLinks),
      links: loopLinks,
      sessions: [],
      since: 0
    })
    expect(view.runs).toHaveLength(1)
    expect(view.runs[0].lead).not.toBeNull()
    expect(view.runs[0].key.startsWith('closed:')).toBe(false)
  })

  // C3 (30.11): a lead handed over by launching its successor — the successor is started by a closed
  // chat, so its block is named by that closed chat, yet the open successor is the block's head.
  it('heads a closed-started block with the open lead that has workers under it', () => {
    const view = hqPlusWorkView({
      tree: hqPlusChatTree(
        [
          chat('lead-9', 'working', 10),
          chat('c1', 'working', 9),
          chat('c2', 'working', 8),
          chat('b3', 'done', 3)
        ],
        links([
          ['lead-9', 'lead-8'],
          ['c1', 'lead-9'],
          ['c2', 'lead-9'],
          ['b3', 'lead-9']
        ])
      ),
      links: null,
      sessions: [],
      since: 0
    })
    expect(view.runs).toHaveLength(1)
    const [run] = view.runs
    expect(run.lead).toBeNull()
    expect(run.hub?.key).toBe('lead-9')
    expect(run.rows.map((row) => row.item.key).sort()).toEqual(['b3', 'c1', 'c2', 'lead-9'])
  })

  it('has no hub when the closed lead only left chats with no team of their own', () => {
    const view = hqPlusWorkView({
      tree: hqPlusChatTree(
        [chat('a', 'working', 2), chat('b', 'working', 1)],
        links([
          ['a', 'gone'],
          ['b', 'gone']
        ])
      ),
      links: null,
      sessions: [],
      since: 0
    })
    expect(view.runs[0].hub).toBeNull()
  })

  it('takes the open lead as its own hub', () => {
    const view = hqPlusWorkView({
      tree: hqPlusChatTree([chat('l', 'working', 2), chat('w', 'working', 1)], links([['w', 'l']])),
      links: null,
      sessions: [],
      since: 0
    })
    expect(view.runs[0].hub?.key).toBe('l')
    expect(view.runs[0].hub).toBe(view.runs[0].lead)
  })

  it('takes the first line with words, without markdown marks', () => {
    expect(hqPlusFirstLine('\n\n## **Done**: merged\nmore')).toBe('Done: merged')
    expect(hqPlusFirstLine('- `fix` shipped')).toBe('fix shipped')
    expect(hqPlusFirstLine('  \n ')).toBeNull()
    expect(hqPlusFirstLine(undefined)).toBeNull()
  })

  it('finds the MR the reply names', () => {
    expect(hqPlusMrOf('Готово, MR !41 влит')).toBe('!41')
    expect(hqPlusMrOf('see https://gitlab.com/acme/x/-/merge_requests/365 ok')).toBe('!365')
    expect(hqPlusMrOf('PR https://github.com/acme/x/pull/12')).toBe('#12')
    expect(hqPlusMrOf('(!7) in review')).toBe('!7')
    expect(hqPlusMrOf('Done!41 and wow!')).toBeNull()
    expect(hqPlusMrOf('no merge request here')).toBeNull()
    expect(hqPlusMrOf(null)).toBeNull()
  })
})

describe('HQ+ lead card stays', () => {
  const run = (open: HqChatItem[], facts: HqChatLinksResult, order?: string[]) => {
    const view = hqPlusWorkView({
      tree: hqPlusChatTree(open, facts),
      links: facts,
      sessions: [],
      since: 0,
      chats: open,
      order
    })
    return view.runs
  }
  const facts = links([
    ['w1', 'lead-a'],
    ['w2', 'lead-a'],
    ['x1', 'lead-b']
  ])
  const all = [
    chat('lead-a', 'done', 10),
    chat('w1', 'working', 20),
    chat('w2', 'working', 30),
    chat('lead-b', 'done', 40),
    chat('x1', 'working', 50)
  ]

  it('lead card stays with the same key when the lead chat closes', () => {
    const before = run(all, facts).find((r) => r.rows.some((row) => row.item.key === 'w1'))
    const after = run(
      all.filter((c) => c.key !== 'lead-a'),
      facts
    ).find((r) => r.rows.some((row) => row.item.key === 'w1'))
    expect(before?.key).toBe('lead:lead-a')
    expect(after?.key).toBe('lead:lead-a')
    expect(after?.lead).toBeNull()
    expect(after?.rows.map((row) => row.item.key).sort()).toEqual(['w1', 'w2'])
  })

  it('lead card stays when every worker is closed, and goes when the lead is closed too', () => {
    const noWorkers = all.filter((c) => c.key !== 'w1' && c.key !== 'w2')
    expect(run(noWorkers, facts).map((r) => r.key)).toContain('lead:lead-a')
    expect(
      run(
        noWorkers.filter((c) => c.key !== 'lead-a'),
        facts
      ).map((r) => r.key)
    ).not.toContain('lead:lead-a')
  })

  it('keeps one lead card for two open chats of one handoff chain (Codex 02.12)', () => {
    const chain: HqChatLinksResult = {
      ...links([['w1', 'lead-a']]),
      continues: [{ sessionId: 'lead-a2', fromSessionId: 'lead-a' }]
    }
    const open = [chat('lead-a', 'done', 10), chat('lead-a2', 'done', 20)]
    const keys = run(open, chain).map((r) => r.key)
    expect(keys.filter((key) => key === 'lead:lead-a')).toHaveLength(1)
    expect(new Set(keys).size).toBe(keys.length)
    // the chain's newest chat heads the card, the older one stays in it
    const card = run(open, chain).find((r) => r.key === 'lead:lead-a')
    expect(card?.lead?.key).toBe('lead-a2')
    expect(card?.rows.map((row) => row.item.key).sort()).toEqual(['lead-a', 'lead-a2'])
  })

  it('heads the chain card with the newest open chat, even when a later one is closed', () => {
    const chain: HqChatLinksResult = {
      ...links([['w1', 'lead-a']]),
      continues: [
        { sessionId: 'lead-b', fromSessionId: 'lead-a' },
        { sessionId: 'lead-c', fromSessionId: 'lead-b' }
      ]
    }
    const card = run([chat('lead-a', 'done', 30), chat('lead-b', 'done', 20)], chain).find(
      (r) => r.key === 'lead:lead-a'
    )
    expect(card?.lead?.key).toBe('lead-b')
  })

  it("the chain's successor heads the card with workers open too, even if the predecessor was reopened later", () => {
    const chain: HqChatLinksResult = {
      ...links([['w1', 'lead-a']]),
      continues: [{ sessionId: 'lead-a2', fromSessionId: 'lead-a' }]
    }
    const open = [
      chat('lead-a2', 'done', 20),
      chat('lead-a', 'done', 90),
      chat('w1', 'working', 30)
    ]
    const withWorker = run(open, chain).find((r) => r.key === 'lead:lead-a')
    const without = run(
      open.filter((c) => c.key !== 'w1'),
      chain
    ).find((r) => r.key === 'lead:lead-a')
    expect(withWorker?.lead?.key).toBe('lead-a2')
    expect(without?.lead?.key).toBe('lead-a2')
  })

  it('lead card stays in its slot when other chats close', () => {
    const first = run(all, facts)
    const order = first.map((r) => r.key)
    // The worker closes: lead-a's head changes, its place must not.
    // Only lead-a's newest worker is left, and it is newer than lead-b: naturally lead-a would lead.
    const open = [
      ...all.filter((c) => c.key !== 'lead-a' && c.key !== 'w2'),
      chat('w3', 'working', 100)
    ]
    const more = links([
      ['w1', 'lead-a'],
      ['w3', 'lead-a'],
      ['x1', 'lead-b']
    ])
    const next = run(
      open.filter((c) => c.key !== 'w1'),
      more,
      order
    )
    expect(
      run(
        open.filter((c) => c.key !== 'w1'),
        more
      ).map((r) => r.key)
    ).not.toEqual(order)
    const keys = next.map((r) => r.key)
    expect(keys.indexOf('lead:lead-a')).toBe(order.indexOf('lead:lead-a'))
    expect(keys.indexOf('lead:lead-b')).toBe(order.indexOf('lead:lead-b'))
  })

  it('lead card stays out of the order rule for new cards', () => {
    const swapped = hqPlusStableRunOrder([{ key: 'b' }, { key: 'new' }, { key: 'a' }], ['a', 'b'])
    expect(swapped.map((r) => r.key)).toEqual(['a', 'new', 'b'])
  })
})
