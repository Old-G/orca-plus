import { hqWaitingFor } from '../../../../../shared/hq-status-line'
import { describe, expect, it } from 'vitest'
import type {
  DashboardCard,
  DashboardWorkspace
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { buildHqChatList } from '../hq/hq-chat-list'
import {
  hqPlusChatOfSession,
  hqPlusChatIsIdle,
  hqPlusChatWaitingLabel,
  hqPlusTerminalTabMates
} from './hq-plus-chats'
import { hqPlusChatState } from './hq-plus-chat-state'

const workspace: DashboardWorkspace = {
  repoId: 'repo-1',
  worktreeId: 'wt-1',
  repoName: 'acme',
  worktreeName: 'main',
  hostKind: 'local',
  executionHostId: 'local',
  workspaceKind: 'worktree'
}

const chatTab = (id: string): Tab => ({
  id,
  entityId: `session-${id}`,
  groupId: 'group-1',
  worktreeId: 'wt-1',
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  label: 'Claude',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

const card = (tabId: string, bucket: DashboardCard['bucket'], at: number): DashboardCard => ({
  paneKey: `${tabId}:leaf`,
  ptyId: null,
  agentType: 'claude',
  bucket,
  dotState: bucket === 'working' ? 'working' : 'done',
  task: '',
  repoId: 'repo-1',
  worktreeId: 'wt-1',
  tabId,
  leafId: 'leaf',
  repoName: 'acme',
  worktreeName: 'main',
  startedAt: at,
  finishedAt: null,
  stateChangedAt: at,
  unseen: false
})

describe('HQ+ chats', () => {
  it('folds as idle only chats that finished and were read, not unread, working or just opened', () => {
    const now = 60 * 60_000
    const opened = { ...chatTab('tab-opened'), createdAt: now - 1000 }
    const items = buildHqChatList(
      {
        workspaces: [workspace],
        cards: [
          card('tab-read', 'done', 40),
          { ...card('tab-unread', 'done', 40), unseen: true },
          card('tab-working', 'working', 40)
        ]
      },
      [
        chatTab('tab-read'),
        chatTab('tab-unread'),
        chatTab('tab-working'),
        opened,
        chatTab('tab-stale')
      ]
    )

    const idle = items.filter((item) => hqPlusChatIsIdle(item, now)).map((item) => item.key)

    expect(idle).toHaveLength(2)
    expect(idle.some((key) => key.includes('tab-read'))).toBe(true)
    expect(idle.some((key) => key.includes('tab-stale'))).toBe(true)
  })

  // Custom build (hq-plus-close-terminal): × on a terminal agent names who closes with it.
  it('counts the other agents sharing a terminal tab, none for a native chat', () => {
    const split = { ...card('term-1', 'working', 5), paneKey: 'term-1:leaf-2', leafId: 'leaf-2' }
    const items = buildHqChatList(
      {
        cards: [
          card('term-1', 'done', 4),
          split,
          card('term-2', 'done', 3),
          card('tab-chat', 'done', 2)
        ],
        workspaces: [workspace]
      },
      [chatTab('tab-chat')]
    )
    const terminal = items.find((item) => item.key === 'term-1:leaf')
    const alone = items.find((item) => item.key === 'term-2:leaf')
    const chat = items.find((item) => item.kind === 'chat')
    expect(terminal && hqPlusTerminalTabMates(items, terminal)).toBe(1)
    expect(alone && hqPlusTerminalTabMates(items, alone)).toBe(0)
    expect(chat && hqPlusTerminalTabMates(items, chat)).toBe(0)
  })
})

// Custom build (hq-plus-chat-waiting, owner 02.11).
describe('a chat that asks to stay open', () => {
  it('reads what it waits for from the end of its last turn', () => {
    expect(hqWaitingFor('Сделал макет.\n\nНе закрывай: жду твоего решения по макету.')).toBe(
      'жду твоего решения по макету'
    )
    expect(hqWaitingFor('Итог.\n**Не закрывай, жду ответа от Ann**')).toBe('жду ответа от Ann')
    expect(hqWaitingFor("Done.\nDon't close: waiting for Bob")).toBe('waiting for Bob')
  })

  it('says nothing when the chat may be closed or the line is far above', () => {
    expect(hqWaitingFor('Готово.\nЧат можно закрывать.')).toBeNull()
    expect(hqWaitingFor('Не закрывай: жду Ann\na\nb\nc\nd')).toBeNull()
    expect(hqWaitingFor(null)).toBeNull()
  })

  // Custom build (hq-plus-waiting-after-read, owner 02.11).
  it('stays «done» while unread and says «waiting» once the owner has read it', () => {
    const items = buildHqChatList(
      {
        workspaces: [workspace],
        cards: [
          { ...card('tab-unread', 'done', 40), unseen: true },
          card('tab-read', 'done', 30),
          card('tab-busy', 'working', 20)
        ]
      },
      [chatTab('tab-unread'), chatTab('tab-read'), chatTab('tab-busy')]
    )
    const of = (tab: string) => items.find((item) => item.key.includes(tab))!
    const said = 'Готово.\nНе закрывай: жду ответа от Ann'

    expect(of('tab-unread').group).toBe('done')
    expect(hqPlusChatWaitingLabel(of('tab-unread'), said)).toBeNull()
    expect(hqPlusChatWaitingLabel(of('tab-read'), said)).toBe('жду ответа от Ann')
    expect(hqPlusChatWaitingLabel(of('tab-busy'), said)).toBeNull()
  })
})

// Custom build (hq-plus-chat-verdict): the row names what the chat's last line says.
describe('what a chat says about closing', () => {
  const now = 60 * 60_000
  const items = buildHqChatList(
    {
      workspaces: [workspace],
      cards: [
        { ...card('tab-unread', 'done', 40), unseen: true },
        card('tab-read', 'done', 30),
        card('tab-busy', 'working', 20),
        { ...card('tab-stopped', 'done', 10), verdict: 'interrupted' }
      ]
    },
    [
      ...['tab-unread', 'tab-read', 'tab-busy', 'tab-stopped', 'tab-old'].map(chatTab),
      { ...chatTab('tab-new'), createdAt: now - 1000 }
    ]
  )
  const label = (tab: string, reply: string | null) =>
    hqPlusChatState(
      items.find((item) => item.key.includes(tab))!,
      now,
      reply
    ).chip?.label ?? null

  it('says «can close» when the last line allows it', () => {
    expect(label('tab-read', 'Готово.\nЧат можно закрывать')).toBe('can close')
    expect(label('tab-old', 'Готово.\n**Чат можно закрывать.**')).toBe('can close')
  })

  it('keeps «waiting» for a chat that asks to stay open', () => {
    expect(label('tab-read', 'Готово.\nНе закрывай: жду Ann')).toBe('waiting')
    expect(label('tab-read', 'Не закрывай: жду Ann\nЧат можно закрывать')).toBe('waiting')
  })

  it('says «no verdict» only for a whole answer with neither line', () => {
    expect(label('tab-read', 'Готово, проверил.')).toBe('no verdict')
    expect(label('tab-read', null)).toBeNull()
    const preview = items.map((item) =>
      item.card ? { ...item, card: { ...item.card, lastAgentMessage: 'Готово, пров' } } : item
    ) as typeof items
    const read = preview.find((item) => item.key.includes('tab-read'))!
    expect(hqPlusChatState(read, now, null).chip).toBeNull()
  })

  it('claims neither when the auto-close rule would hold the chat open', () => {
    expect(label('tab-read', 'Выкатить сейчас? Могу сегодня.\nЧат можно закрывать')).toBeNull()
  })

  // Custom build (hq-plus-asks-owner, owner 31.12): the owner sees where he is waited for without opening it.
  it('says «waits on you» when the last answer asks the owner, read or not', () => {
    for (const reply of [
      'Готово.\nВыкатить сейчас?\nЧат можно закрывать',
      'NEEDS DECISION: SQLite или Markdown',
      'Готово.\nНе закрывай: жду твоего решения'
    ]) {
      expect(label('tab-unread', reply)).toBe('waits on you')
      expect(label('tab-read', reply)).toBe('waits on you')
      expect(label('tab-busy', reply)).toBe('working')
      expect(label('tab-stopped', reply)).not.toBe('waits on you')
    }
  })

  it('keeps an unread chat that waits for someone else «done», unless that name means the owner', () => {
    const unread = items.find((item) => item.key.includes('tab-unread'))!
    const reply = 'Готово.\nНе закрывай: жду Ann'
    expect(label('tab-unread', reply)).toBe('done')
    expect(hqPlusChatState(unread, now, reply, ['Ann']).chip?.label).toBe('waits on you')
  })

  it('leaves unread, working, new and stopped chats as they were', () => {
    for (const reply of ['Готово.\nЧат можно закрывать', 'Готово.']) {
      expect(label('tab-unread', reply)).toBe('done')
      expect(label('tab-busy', reply)).toBe('working')
      expect(label('tab-new', reply)).toBe('starting')
      expect(label('tab-stopped', reply)).toBeNull()
    }
  })
})

it('resolves a moved conversation by session only and refuses duplicate live addresses', () => {
  const row = chatTab('slot')
  const moved = { ...row, entityId: 'original' }
  const reused = { ...row, id: 'structured-agent-session-original', entityId: 'other' }
  const items = buildHqChatList({ workspaces: [workspace], cards: [] }, [moved, reused])
  expect(hqPlusChatOfSession(items, 'original')?.key).toBe('wt-1\u0000slot')
  expect(hqPlusChatOfSession([...items, ...items], 'original')).toBeNull()
})
