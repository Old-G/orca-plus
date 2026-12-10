// Custom build (owner 10.12, «я хочу видеть в роутере, что именно мы взяли и в какой чат передали»): a Router
// card for something from ClickUp, mail or GitLab — the card's `channel` names the service and its `ts` the
// one thing in it (a ClickUp comment, a letter, an MR note), so one source is one card. No Slack message
// stands behind it.
import { hqSourceService } from './hq-source-link'

export const HQ_EXTERNAL_CHANNELS = ['clickup', 'gmail', 'gitlab'] as const
export type HqExternalChannel = (typeof HQ_EXTERNAL_CHANNELS)[number]

export function hqIsExternalChannel(channel: string): channel is HqExternalChannel {
  return (HQ_EXTERNAL_CHANNELS as readonly string[]).includes(channel)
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
    const comment = url.searchParams.get('comment')
    const task = /\/t\/(?:\d+\/)?([^/?#]+)/.exec(url.pathname)?.[1] ?? null
    if (comment) {
      return { channel: 'clickup', ts: `comment:${comment}` }
    }
    return task ? { channel: 'clickup', ts: `task:${task}` } : null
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
