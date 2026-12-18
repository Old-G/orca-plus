import { describe, expect, it } from 'vitest'
import type { HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { HqChatItem } from '../hq/hq-chat-list'
import { hqPlusChatTree, type HqPlusTreeRow } from './hq-plus-chat-tree'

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

const links = (
  spawned: [child: string, parent: string, at?: number, via?: 'launch' | 'send'][],
  continues: [next: string, from: string][] = []
): HqChatLinksResult => ({
  links: spawned.map(([sessionId, parentSessionId, at = 1, via = 'launch']) => ({
    sessionId,
    parentSessionId,
    via,
    at
  })),
  continues: continues.map(([sessionId, fromSessionId]) => ({ sessionId, fromSessionId }))
})

const shape = (rows: ReturnType<typeof hqPlusChatTree>): string[] =>
  rows.map((row) => `${'  '.repeat(row.depth)}${row.item.key}`)

describe('HQ+ «By work» tree', () => {
  it('heads a tree with a lead that started no chat yet (hq-lead-always-shown)', () => {
    const items = [chat('lead', 'quiet', 10, 'hq'), chat('other', 'quiet', 20, 'hq')]
    expect(shape(hqPlusChatTree(items, null))).toEqual([])
    expect(shape(hqPlusChatTree(items, null, (item) => item.key === 'lead'))).toEqual(['lead'])
  })

  it('puts chats a chat started under it, across projects, and the rest beside', () => {
    const rows = hqPlusChatTree(
      [
        chat('brain', 'working', 10, 'orca'),
        chat('dev', 'needs', 20, 'support'),
        chat('strata', 'working', 30, 'strata'),
        chat('remote', 'done', 40, 'orca')
      ],
      links([
        ['dev', 'brain'],
        ['strata', 'brain']
      ])
    )
    expect(shape(rows)).toEqual(['brain', '  strata', '  dev'])
  })

  // Custom build (hq-stable-chat-order, owner 25.11): what the chats do never reorders the tree.
  it('keeps leads and workers in place whatever they do; a new worker takes the top under its lead', () => {
    const tree = (groups: HqChatItem['group'][]): string[] =>
      shape(
        hqPlusChatTree(
          [
            chat('lead-a', groups[0], 10),
            chat('w1', groups[1], 20),
            chat('w2', groups[2], 30),
            chat('lead-b', groups[3], 15),
            chat('w3', groups[4], 25)
          ],
          links([
            ['w1', 'lead-a'],
            ['w2', 'lead-a'],
            ['w3', 'lead-b']
          ])
        )
      )
    const calm = tree(['quiet', 'quiet', 'quiet', 'quiet', 'quiet'])
    expect(calm).toEqual(['lead-b', '  w3', 'lead-a', '  w2', '  w1'])
    expect(tree(['needs', 'needs', 'working', 'done', 'needs'])).toEqual(calm)
    expect(
      shape(
        hqPlusChatTree(
          [
            chat('lead-a', 'quiet', 10),
            chat('w1', 'needs', 20),
            chat('w2', 'quiet', 30),
            chat('w4', 'working', 40)
          ],
          links([
            ['w1', 'lead-a'],
            ['w2', 'lead-a'],
            ['w4', 'lead-a']
          ])
        )
      )
    ).toEqual(['lead-a', '  w4', '  w2', '  w1'])
  })

  it('without links lists no tree; lone chats stay under their projects', () => {
    const rows = hqPlusChatTree(
      [chat('a', 'done', 10), chat('b', 'needs', 5), chat('c', 'working', 20)],
      null
    )
    expect(shape(rows)).toEqual([])
  })

  it('a handoff is the same line: the new chat takes the parent place and keeps the children', () => {
    const rows = hqPlusChatTree(
      [chat('parent-2', 'working', 50), chat('child', 'working', 20)],
      links([['child', 'parent-1']], [['parent-2', 'parent-1']])
    )
    expect(shape(rows)).toEqual(['parent-2', '  child'])
  })

  it('a handed-off child stays under its parent, and is never its own parent', () => {
    const rows = hqPlusChatTree(
      [chat('parent', 'working', 10), chat('child-2', 'done', 30)],
      links(
        [
          ['child-1', 'parent'],
          ['child-2', 'child-1']
        ],
        [['child-2', 'child-1']]
      )
    )
    expect(shape(rows)).toEqual(['parent', '  child-2'])
  })

  it('a closed parent passes its children to the open chat above it', () => {
    const rows = hqPlusChatTree(
      [chat('top', 'working', 10), chat('leaf', 'working', 30)],
      links([
        ['middle', 'top'],
        ['leaf', 'middle']
      ])
    )
    expect(shape(rows)).toEqual(['top', '  leaf'])
  })

  it('retains open leads after a closed launcher or a relay, without losing their workers', () => {
    const rows = hqPlusChatTree(
      [
        chat('team', 'working', 4),
        chat('child', 'working', 3),
        chat('solo', 'working', 2),
        chat('sender', 'quiet', 1)
      ],
      links([
        ['team', 'old'],
        ['child', 'team'],
        ['solo', 'sender', 3, 'send']
      ]),
      (item) => item.key === 'team' || item.key === 'solo'
    )
    expect(rows.map((row) => [row.item.key, row.depth, row.startedBy])).toEqual([
      ['team', 0, null],
      ['child', 1, null],
      ['solo', 0, null]
    ])
  })

  it('a chat whose starter was closed stays in the tree on its own, without a parent', () => {
    const rows = hqPlusChatTree(
      [chat('step-4', 'working', 30, 'hq'), chat('other', 'working', 40)],
      links([['step-4', 'brain']])
    )
    expect(shape(rows)).toEqual(['step-4'])
  })

  it('a chat a closed chat only wrote to goes back to its project', () => {
    const rows = hqPlusChatTree([chat('old', 'done', 30)], links([['old', 'gone', 1, 'send']]))
    expect(shape(rows)).toEqual([])
  })

  it('a loop in the links leaves every chat listed once', () => {
    const rows = hqPlusChatTree(
      [chat('a', 'working', 10), chat('b', 'working', 20)],
      links([
        ['a', 'b'],
        ['b', 'a']
      ])
    )
    expect(rows.length).toBeLessThanOrEqual(2)
    expect(new Set(rows.map((row) => row.item.key)).size).toBe(rows.length)
  })

  it('the open root of a loop names no closed lead (codex review 08.11)', () => {
    const rows = hqPlusChatTree(
      [chat('a', 'working', 10), chat('b', 'working', 20)],
      links([
        ['a', 'b'],
        ['b', 'a']
      ])
    )
    const roots = rows.filter((row) => row.depth === 0)
    expect(roots.length).toBeGreaterThan(0)
    for (const root of roots) {
      expect(root.startedBy).toBeNull()
    }
  })

  it('counts the chats right under a chat and names the closed lead of a lone worker', () => {
    const rows = hqPlusChatTree(
      [
        chat('lead', 'working', 10),
        chat('a', 'working', 20),
        chat('b', 'done', 30),
        chat('a1', 'working', 40),
        chat('worker', 'needs', 50)
      ],
      links([
        ['a', 'lead'],
        ['b', 'lead'],
        ['a1', 'a'],
        ['mid', 'gone-lead'],
        ['worker', 'mid']
      ])
    )
    const of = (key: string): HqPlusTreeRow | undefined => rows.find((row) => row.item.key === key)
    expect(of('lead')).toMatchObject({ depth: 0, children: 2, startedBy: null, earlier: false })
    expect(of('a')).toMatchObject({ depth: 1, children: 1, startedBy: null })
    expect(of('a1')).toMatchObject({ depth: 2, children: 0 })
    expect(of('worker')).toMatchObject({ depth: 0, children: 0, startedBy: 'gone-lead' })
  })

  it('marks the older chats of a handed-off line as earlier', () => {
    const rows = hqPlusChatTree(
      [chat('lead-1', 'done', 10), chat('lead-2', 'working', 20), chat('kid', 'working', 30)],
      links([['kid', 'lead-1']], [['lead-2', 'lead-1']])
    )
    expect(rows.map((row) => [row.item.key, row.earlier, row.children])).toEqual([
      ['lead-2', false, 1],
      ['lead-1', true, 0],
      ['kid', false, 0]
    ])
  })

  it('the earliest link wins for a chat handed work by two chats', () => {
    const rows = hqPlusChatTree(
      [chat('first', 'working', 10), chat('second', 'working', 20), chat('kid', 'done', 30)],
      links([
        ['kid', 'second', 9],
        ['kid', 'first', 5]
      ])
    )
    expect(shape(rows)).toEqual(['first', '  kid'])
  })
})
