import { describe, expect, it } from 'vitest'
import { HqChatWireListSchema } from '../../shared/hq-chat-wire'
import { publishHqBoard, publishHqChatList, readHqChatList } from './hq-chat-list-snapshot'

const row = {
  key: 'k1',
  group: 'needs',
  worktreeId: 'w1',
  paneKey: 'tab:leaf',
  executionHostId: 'local',
  projectName: 'orca-custom',
  worktreeName: 'custom',
  title: 'Лента',
  preview: 'Which tenant?',
  agentType: 'claude',
  unseen: true,
  sortAt: 5,
  color: '#f97316'
}

describe('HQ chat list snapshot', () => {
  it('keeps the rows that parse and dates the publish', () => {
    expect(publishHqChatList([row, { ...row, key: 'k2', group: 'nope' }, 'junk'], 1_000)).toBe(1)
    expect(readHqChatList()).toEqual({ items: [row], publishedAt: 1_000 })
    expect(publishHqChatList('not a list', 2_000)).toBe(0)
    expect(readHqChatList()).toEqual({ items: [], publishedAt: 2_000 })
  })

  it('keeps the last good board through a broken one and a new list', () => {
    const board = {
      computedAt: 3_000,
      rooms: [{ room: null, active: [], other: [], loose: [] }]
    }
    expect(publishHqBoard(board)).toBe(true)
    expect(publishHqBoard({ computedAt: 4_000, rooms: 'junk' })).toBe(false)
    publishHqChatList([row], 5_000)
    expect(readHqChatList()).toEqual({ items: [row], publishedAt: 5_000, board })
  })

  it('an older Mac without a board and a newer one with an unreadable board both keep the chats', () => {
    const list = { items: [row], publishedAt: 1_000 }
    expect(HqChatWireListSchema.parse(list).items).toEqual([row])
    const unreadable = HqChatWireListSchema.parse({ ...list, board: { computedAt: 'soon' } })
    expect(unreadable.items).toEqual([row])
    expect(unreadable.board).toBeUndefined()
  })
})
