import { slackRequest } from './slack-request'
import type { HqIntakeDraft } from '../hq-today/hq-slack-intake-suggest'

/** Links in Slack's markup, before it is flattened for reading. */
export function slackTextLinks(text: string): string[] {
  const links = new Set<string>()
  for (const match of text.matchAll(/<(https?:\/\/[^|>]+)(?:\|[^>]*)?>/g)) {
    links.add(match[1])
  }
  return [...links]
}

// Why: reactions.list carries no permalink; a link built from the workspace URL costs no call.
const workspaceUrls = new Map<string, string | null>()

export async function workspaceUrl(token: string): Promise<string | null> {
  if (!workspaceUrls.has(token)) {
    const url = (await slackRequest(token, 'auth.test')).url
    workspaceUrls.set(token, typeof url === 'string' && url.trim() ? url : null)
  }
  return workspaceUrls.get(token) ?? null
}

/** Slack's message link: `<workspace>/archives/<channel>/p<ts>`, with the thread for a reply. */
export function slackMessageUrl(
  base: string,
  channel: string,
  ts: string,
  threadTs: string | null
): string {
  const link = `${base.replace(/\/?$/, '/')}archives/${channel}/p${ts.replace('.', '')}`
  return threadTs && threadTs !== ts ? `${link}?thread_ts=${threadTs}&cid=${channel}` : link
}

export function slackVenue(channel: string): HqIntakeDraft['venue'] {
  return channel.startsWith('D') ? 'dm' : channel.startsWith('G') ? 'group' : 'channel'
}
