// Custom build (approve-clickup-chat): resolve a held send or edit without retaining private names.
import { withClickUpSession, type ClickUpSession } from './clickup-client'
import { clickUpRequest } from './clickup-request'
import { asClickUpRecord as record } from './clickup-task-mapping'

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
}

function member(value: unknown): { id: string; name: string } {
  const row = record(value)
  const user = record(row.user ?? row)
  return {
    id: text(row.user_id) || text(user.id) || text(value),
    name: text(user.username) || text(user.name) || text(user.email)
  }
}

async function directName(
  session: ClickUpSession,
  list: unknown[],
  explicit = false
): Promise<string | null> {
  const members = list.map(member)
  if (!members.length || members.some(({ id }) => !id)) {
    return null
  }
  const viewer = session.viewer.id
  // The MCP sender may differ from the desktop account. Never hide either participant.
  const participants = members.map((entry) =>
    entry.id === viewer ? { ...entry, name: session.viewer.username } : entry
  )
  const names = new Map<string, string>()
  if (participants.some(({ name }) => !name)) {
    // v3 can return bare user ids. Only the connected workspace may supply their names.
    const { teams } = record(await clickUpRequest(session.token, '/team'))
    const team = Array.isArray(teams)
      ? teams.map(record).find((item) => text(item.id) === session.workspaceId)
      : undefined
    if (Array.isArray(team?.members)) {
      for (const entry of team.members) {
        const user = member(entry)
        names.set(user.id, user.name)
      }
    }
  }
  const resolved = participants.map(({ id, name }) => name || names.get(id))
  return resolved.every(Boolean)
    ? `${explicit ? 'DM with' : 'DM participants:'} ${resolved.join(', ')}`
    : null
}

export async function getClickUpChatChannelName(
  input: unknown,
  onChannel?: (id: string | null) => void
): Promise<string | null> {
  const args = record(input)
  return withClickUpSession(async (session) => {
    if (args.workspace_id != null && text(args.workspace_id) !== session.workspaceId) {
      return null
    }
    const chat = (path: string) =>
      clickUpRequest(session.token, `/workspaces/${session.workspaceId}/chat/${path}`, {}, 'v3')
    const messageId = text(args.parent_message_id) || text(args.message_id)
    let id = text(args.channel_id)
    if (messageId) {
      // A reply follows its parent even if the caller provided a different channel.
      const body = record(await chat(`messages/${encodeURIComponent(messageId)}`))
      const message = record(body.data ?? body)
      if (
        (message.id != null && text(message.id) !== messageId) ||
        (message.workspace_id != null && text(message.workspace_id) !== session.workspaceId)
      ) {
        return null
      }
      id = text(message.parent_channel) || text(message.channel_id) || text(message.room_id)
    } else if (Array.isArray(args.user_ids) && args.user_ids.length) {
      return id ? null : directName(session, args.user_ids, true)
    }
    if (!id) {
      return null
    }
    onChannel?.(id)
    const path = `channels/${encodeURIComponent(id)}`
    const body = record(await chat(path))
    const channel = record(body.data ?? body)
    if (
      (channel.workspace_id != null && text(channel.workspace_id) !== session.workspaceId) ||
      (channel.id != null && text(channel.id) !== id)
    ) {
      onChannel?.(null)
      return null
    }
    const type = text(channel.type).toUpperCase()
    if (type !== 'DM' && type !== 'GROUP_DM') {
      return text(channel.name) ? `#${text(channel.name)}` : null
    }
    if (Array.isArray(channel.members) && channel.members.length) {
      return directName(session, channel.members)
    }
    const raw = await chat(`${path}/members`)
    const wrapper = record(raw)
    if (wrapper.next_cursor || wrapper.has_more) {
      return null
    }
    const list = Array.isArray(raw) ? raw : (wrapper.data ?? wrapper.members)
    return Array.isArray(list) ? directName(session, list) : null
  }).catch(() => null)
}
