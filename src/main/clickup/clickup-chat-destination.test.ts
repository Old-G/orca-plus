import { beforeEach, expect, it, vi } from 'vitest'
import { getClickUpChatChannelName as identify } from './clickup-chat-destination'
import { clickUpRequest } from './clickup-request'

vi.mock('./clickup-client', () => ({
  withClickUpSession: (run: (session: unknown) => Promise<unknown>) =>
    run({ viewer: { id: '1', username: 'Owner' }, workspaceId: '9', token: 'stub' })
}))
vi.mock('./clickup-request', () => ({ clickUpRequest: vi.fn() }))
const get = vi.mocked(clickUpRequest)
const directory = {
  teams: [
    { id: '8', members: [{ user: { id: 2, username: 'Wrong' } }] },
    { id: '9', members: [{ user: { id: 2, username: 'Ann' } }] }
  ]
}
beforeEach(() => {
  get.mockReset()
})

it('joins bare member ids to the selected workspace and refreshes on the next draft', async () => {
  get
    .mockResolvedValueOnce({ id: 'c', type: 'DM', members: ['1', '2'] })
    .mockResolvedValueOnce(directory)
  expect(await identify({ channel_id: 'c' })).toBe('DM participants: Owner, Ann')
  expect(get).toHaveBeenCalledWith('stub', '/workspaces/9/chat/channels/c', {}, 'v3')
  get.mockResolvedValueOnce({ type: 'CHANNEL', name: 'new' })
  expect(await identify({ channel_id: 'c' })).toBe('#new')
})

it('reads the member endpoint for an unnamed direct chat', async () => {
  get
    .mockResolvedValueOnce({ type: 'DM' })
    .mockResolvedValueOnce({ data: [{ id: '1' }, { user: { id: 2, username: 'Ann' } }] })
  expect(await identify({ channel_id: 'c' })).toBe('DM participants: Owner, Ann')
  expect(get).toHaveBeenLastCalledWith('stub', '/workspaces/9/chat/channels/c/members', {}, 'v3')
})

it('names self and explicit users without a channel lookup', async () => {
  expect(await identify({ user_ids: ['1'] })).toBe('DM with Owner')
  get.mockResolvedValueOnce(directory)
  expect(await identify({ user_ids: ['2'] })).toBe('DM with Ann')
  get.mockResolvedValueOnce(directory)
  expect(await identify({ user_ids: ['1', '2'] })).toBe('DM with Owner, Ann')
  expect(get).toHaveBeenCalledTimes(2)
})

it.each([{ parent_message_id: 'm', channel_id: 'ignored' }, { message_id: 'm' }])(
  'follows the actual message for %o',
  async (args) => {
    get
      .mockResolvedValueOnce({ data: { parent_channel: 'actual' } })
      .mockResolvedValueOnce({ name: 'Acme' })
    expect(await identify(args)).toBe('#Acme')
    expect(get).toHaveBeenNthCalledWith(1, 'stub', '/workspaces/9/chat/messages/m', {}, 'v3')
    expect(get).toHaveBeenNthCalledWith(2, 'stub', '/workspaces/9/chat/channels/actual', {}, 'v3')
  }
)

it('never guesses across workspaces, incomplete groups or a failed thread read', async () => {
  expect(await identify({ workspace_id: '8', channel_id: 'c' })).toBeNull()
  expect(get).not.toHaveBeenCalled()
  get
    .mockResolvedValueOnce({ type: 'GROUP_DM', members: ['1', '2', '3'] })
    .mockResolvedValueOnce(directory)
  expect(await identify({ channel_id: 'c' })).toBeNull()
  get.mockRejectedValueOnce(new Error('offline'))
  expect(await identify({ channel_id: 'ignored', parent_message_id: 'm' })).toBeNull()
  expect(get).toHaveBeenCalledTimes(3)
})

it('withdraws a parent fallback if the channel belongs to another workspace', async () => {
  get
    .mockResolvedValueOnce({ parent_channel: 'actual' })
    .mockResolvedValueOnce({ id: 'actual', workspace_id: '8', name: 'Wrong' })
  let fallback: string | null = 'unknown'
  const name = await identify({ parent_message_id: 'm' }, (id) => {
    fallback = id
  })
  expect(name ?? fallback).toBeNull()
})
