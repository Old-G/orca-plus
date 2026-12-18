// Custom build (owner 10.12, «я хочу видеть в роутере, что именно мы взяли и в какой чат передали»): a Router
// card for something from ClickUp, mail or GitLab — the card's `channel` names the service and its `ts` the
// one thing in it (a ClickUp comment, a letter, an MR note), so one source is one card. No Slack message
// stands behind it.
import { parseClickUpWaitingRef } from './hq-clickup-waiting-source'
import { hqSourceService } from './hq-source-link'

export const HQ_EXTERNAL_CHANNELS = ['clickup', 'gmail', 'gitlab'] as const
export type HqExternalChannel = (typeof HQ_EXTERNAL_CHANNELS)[number]

export function hqIsExternalChannel(channel: string): channel is HqExternalChannel {
  return HQ_EXTERNAL_CHANNELS.some((known) => known === channel)
}

const SERVICE_NAME: Record<HqExternalChannel, string> = {
  clickup: 'ClickUp',
  gmail: 'Mail',
  gitlab: 'GitLab'
}

export function hqExternalServiceName(channel: HqExternalChannel): string {
  return SERVICE_NAME[channel]
}

/** The card's `channel` and `ts` for a link: a ClickUp comment (else its task), a Gmail letter, a GitLab
 *  note (else the MR or page). Null for a Slack link (its own card) or a link of another site. */
export function hqExternalRefOfLink(
  link: string
): { channel: HqExternalChannel; ts: string } | null {
  const service = hqSourceService(link)
  if (service !== 'clickup' && service !== 'gmail' && service !== 'gitlab') {
    return null
  }
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (service === 'clickup') {
    const [ts] = hqClickUpCardIds(link)
    const task = parseClickUpWaitingRef(link)
    if (ts) {
      return { channel: 'clickup', ts }
    }
    return task && 'taskRef' in task ? { channel: 'clickup', ts: `task:${task.taskRef}` } : null
  }
  if (service === 'gmail') {
    // Why the last hash segment: Gmail's own links end in the letter's id (#inbox/<id>, #all/<id>).
    const id = url.hash.split('/').pop()?.trim() || url.searchParams.get('th') || ''
    return id ? { channel: 'gmail', ts: `letter:${id}` } : null
  }
  const note = /^#note_(\d+)$/.exec(url.hash)?.[1]
  if (note) {
    return { channel: 'gitlab', ts: `note:${note}` }
  }
  return { channel: 'gitlab', ts: `page:${url.host}${url.pathname.replace(/\/+$/, '')}` }
}

/** The newest comment and every earlier one in a single receipt. The parent is never a reply. */
export function hqClickUpMessageIds(link: string | null): string[] {
  const ref = parseClickUpWaitingRef(link)
  const id = ref && ('channelId' in ref ? ref.messageId : ref.commentId)
  if (!id || !link) {
    return []
  }
  const also = /[?&]also=([a-zA-Z0-9_,-]+)/.exec(link)?.[1] ?? ''
  return [...new Set([id, ...also.split(',').filter(Boolean)])]
}

export function hqClickUpCardIds(link: string | null): string[] {
  const ref = parseClickUpWaitingRef(link)
  const prefix = ref && 'channelId' in ref ? `chat:${ref.channelId}:` : 'comment:'
  return hqClickUpMessageIds(link).map((id) => prefix + id)
}

export function hqSameExternalMessage(a: string, b: string): boolean {
  if (a === b) {
    return true
  }
  const ids = hqClickUpCardIds(a)
  return !!ids.length && hqClickUpCardIds(b).some((id) => ids.includes(id))
}

/** A delayed batch can leave the read window while the preceding reply is unread. */
export function hqJoinedClickUpReceipt(
  earlier?: string | null,
  latest?: string | null
): string | null {
  const a = parseClickUpWaitingRef(earlier)
  const b = parseClickUpWaitingRef(latest)
  if (!a || !b || !latest || !latest.startsWith('https://') || a.workspaceId !== b.workspaceId) {
    return null
  }
  const same =
    'channelId' in a
      ? 'channelId' in b && a.channelId === b.channelId
      : 'taskRef' in b && a.taskRef === b.taskRef
  const [newest, ...also] = hqClickUpMessageIds(latest)
  const held = hqClickUpMessageIds(earlier ?? null)
  if (!same || !newest || !held.length) {
    return null
  }
  const ids = new Set([...held, ...also])
  ids.delete(newest)
  const url = new URL(latest)
  url.searchParams.delete('also')
  return url.href + (ids.size ? `${url.search ? '&' : '?'}also=${[...ids].join(',')}` : '')
}
