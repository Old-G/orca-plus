import { expect, test } from 'vitest'
import { conversationOf } from './send-conversation'

const keyOf = (
  toolName: string,
  toolInput: Record<string, unknown>,
  externalId = 'x',
  url: string | null = null
) =>
  conversationOf({ toolName, toolInput, cwd: null, attachments: [] }, { externalId, url })
    ?.conversation_key ?? null

const SLACK = 'mcp__slack__send_message'
const COMMENT = 'mcp__clickup__clickup_create_task_comment'
const NOTE = 'mcp__gitlab__create_merge_request_note'
const TS = '1700000000.000100'
const LINK = 'https://acme.slack.com/archives/C0000001/p1700000000000100'

test('a sent letter is filed where Orca+ files it', () => {
  expect(
    conversationOf(
      { toolName: SLACK, toolInput: { channel_id: 'C1' }, cwd: null, attachments: [] },
      { externalId: TS, url: null }
    )
  ).toEqual({ conversation_key: `slack:C1:${TS}`, thread_ref: TS })
  expect(keyOf(SLACK, { channel_id: 'C1', thread_ts: '5.5' }, TS)).toBe('slack:C1:5.5')
  // A person's id is no place, but the link tells which DM it became.
  expect(keyOf(SLACK, { channel_id: 'U1' }, TS)).toBeNull()
  expect(keyOf(SLACK, { channel_id: 'U1' }, TS, LINK)).toBe(`slack:C0000001:${TS}`)
  // A bare link to a reply names the reply, not its thread.
  const root = '1600000000.000100'
  expect(keyOf(SLACK, { channel_id: 'C0000001', thread_ts: root }, TS, LINK)).toBe(
    `slack:C0000001:${root}`
  )
  expect(keyOf(SLACK, { channel_id: 'C0000001' }, TS, `${LINK}?thread_ts=${root}`)).toBe(
    `slack:C0000001:${root}`
  )
  expect(keyOf(COMMENT, { task_id: 'DEV-1' }, '7', 'https://app.clickup.com/t/86abc')).toBe(
    'clickup:DEV-1'
  )
  expect(keyOf(NOTE, { project_id: 'acme/shop', merge_request_iid: 7 })).toBe('gitlab:acme/shop!7')
})

test('a place nobody named is not guessed', () => {
  expect(keyOf(SLACK, { channel_id: 'C1' }, 'fake-1')).toBeNull()
  expect(keyOf(SLACK, { channel_id: '#general' }, TS)).toBeNull()
  expect(keyOf('mcp__slack__schedule_message', { channel_id: 'C1', thread_ts: '5.5' })).toBeNull()
  expect(keyOf('mcp__clickup__send_chat_message', { channel_id: 'c' })).toBeNull()
  expect(keyOf(NOTE, { project_id: 12, merge_request_iid: 7 })).toBeNull()
  expect(keyOf('Bash', { command: 'glab mr note 7 -m hi' })).toBeNull()
})
