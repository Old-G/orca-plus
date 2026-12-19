// Custom build (approve-clickup-chat): names a ClickUp Chat channel for the Approve card — `#name`, or
// `DM with Ann` for a direct chat. API v3 response shape is read tolerantly; any failure names nothing.
import { withClickUpSession } from './clickup-client'
import { CLICKUP_API_V3_BASE_URL, clickUpRequest } from './clickup-request'

const names = new Map<string, string>()

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
}

function memberName(member: unknown): { id: string; name: string } {
  const entry = record(member)
  const user = record(entry.user)
  const pick = (source: Record<string, unknown>): string =>
    text(source.username) || text(source.name) || text(source.email)
  return { id: text(entry.id) || text(user.id), name: pick(entry) || pick(user) }
}

export async function getClickUpChatChannelName(channelId: string): Promise<string | null> {
  const cached = names.get(channelId)
  if (cached) {
    return cached
  }
  try {
    const found = await withClickUpSession(async (session) => {
      const base = `/workspaces/${session.workspaceId}/chat/channels/${encodeURIComponent(channelId)}`
      const body = record(await clickUpRequest(session.token, base, {}, CLICKUP_API_V3_BASE_URL))
      const channel = record(body.data ?? body)
      const name = text(channel.name)
      const type = text(channel.type).toUpperCase()
      if (name && type !== 'DM' && type !== 'GROUP_DM') {
        return `#${name}`
      }
      const raw = await clickUpRequest(session.token, `${base}/members`, {}, CLICKUP_API_V3_BASE_URL)
      const wrapper = record(raw)
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(wrapper.data)
          ? wrapper.data
          : Array.isArray(wrapper.members)
            ? wrapper.members
            : []
      const others = list
        .map(memberName)
        .filter((member) => member.name && member.id !== String(session.viewer.id))
        .map((member) => member.name)
      return others.length > 0 ? `DM with ${others.join(', ')}` : null
    })
    if (found) {
      names.set(channelId, found)
    }
    return found
  } catch {
    return null
  }
}
