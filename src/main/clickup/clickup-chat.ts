import type { ClickUpComment } from '../../shared/clickup-types'
import type { ClickUpChatRef } from '../../shared/hq-clickup-waiting-source'
import { asClickUpRecord, mapClickUpUser } from './clickup-task-mapping'

export type ChatMessage = ClickUpComment & {
  createdAt: number
  editedAt: number | null
  parentId: string | null
}

export type ClickUpChatRead = {
  direct: boolean
  question: ChatMessage | null
  messages: ChatMessage[]
}

function message(value: unknown, channel: string): ChatMessage {
  const raw = asClickUpRecord(value)
  const author = mapClickUpUser({ id: raw.user_id })
  const parentId = raw.parent_message ?? null
  if (
    raw.parent_channel !== channel ||
    typeof raw.id !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(raw.id) ||
    typeof raw.date !== 'number' ||
    !Number.isSafeInteger(raw.date) ||
    raw.date <= 0 ||
    !author ||
    typeof raw.content !== 'string' ||
    (parentId !== null && (typeof parentId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(parentId)))
  ) {
    throw new Error('Invalid ClickUp Chat message or channel')
  }
  return {
    id: raw.id,
    parentId,
    author,
    body: raw.content,
    createdAt: raw.date,
    editedAt:
      typeof raw.date_updated === 'number' &&
      Number.isSafeInteger(raw.date_updated) &&
      raw.date_updated > raw.date
        ? raw.date_updated
        : null
  }
}

export async function readClickUpChat(
  get: (path: string) => Promise<unknown>,
  ref: ClickUpChatRef,
  viewer: { workspaceId: string; id: string; recipient: string },
  after: number
): Promise<ClickUpChatRead> {
  if (ref.workspaceId && ref.workspaceId !== viewer.workspaceId) {
    throw new Error('Different ClickUp workspace')
  }
  const channelPath = `/channels/${encodeURIComponent(ref.channelId)}`
  const channel = asClickUpRecord(asClickUpRecord(await get(channelPath)).data)
  if (channel.id !== ref.channelId || String(channel.workspace_id) !== viewer.workspaceId) {
    throw new Error('Different ClickUp Chat channel')
  }
  const direct = channel.type === 'DM'
  if (direct) {
    const members = asClickUpRecord(await get(`${channelPath}/members`)).data
    const ids = Array.isArray(members) ? members.map((member) => mapClickUpUser(member)?.id) : []
    if (
      ids.length !== 2 ||
      viewer.id === viewer.recipient ||
      !ids.includes(viewer.id) ||
      !ids.includes(viewer.recipient)
    ) {
      throw new Error('ClickUp Chat recipient not verified')
    }
  }
  if (!direct && (!ref.messageId || (channel.type !== 'CHANNEL' && channel.type !== 'GROUP_DM'))) {
    throw new Error('A shared channel needs a question message')
  }
  const question = ref.messageId
    ? message(
        asClickUpRecord(await get(`/messages/${encodeURIComponent(ref.messageId)}`)).data,
        ref.channelId
      )
    : null
  if (question && (question.id !== ref.messageId || question.author?.id !== viewer.id)) {
    throw new Error('ClickUp Chat question does not belong to this account')
  }
  const messages = new Map<string, ChatMessage>()
  const read = async (path: string, parent: string | null) => {
    let cursor = ''
    for (let page = 0; page < 5; page++) {
      const params = new URLSearchParams({ limit: '100', content_format: 'text/plain' })
      if (cursor) {
        params.set('cursor', cursor)
      }
      const result = asClickUpRecord(await get(`${path}?${params}`))
      if (!Array.isArray(result.data)) {
        throw new Error('Missing ClickUp Chat messages')
      }
      const batch = result.data.map((entry) => message(entry, ref.channelId))
      if (batch.some((item) => item.parentId !== parent)) {
        throw new Error('Different ClickUp Chat thread')
      }
      for (const item of batch) {
        const known = messages.get(item.id)
        if (!known || (known.editedAt ?? 0) < (item.editedAt ?? 0)) {
          messages.set(item.id, item)
        }
      }
      // Only the channel endpoint guarantees newest first.
      if (
        !result.next_cursor ||
        (!parent && batch.some((item) => item.createdAt <= (question?.createdAt ?? after)))
      ) {
        return
      }
      if (typeof result.next_cursor !== 'string' || cursor === result.next_cursor) {
        break
      }
      cursor = result.next_cursor
    }
    throw new Error('Incomplete ClickUp Chat history')
  }
  if (direct && !question?.parentId) {
    await read(`${channelPath}/messages`, null)
  }
  if (question) {
    const parent = question.parentId ?? question.id
    await read(`/messages/${encodeURIComponent(parent)}/replies`, parent)
  }
  return { direct, question, messages: [...messages.values()] }
}
