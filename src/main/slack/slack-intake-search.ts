import { hqIntakeKey, HQ_INTAKE_TEXT_MAX } from '../../shared/hq-slack-intake'
import type { HqIntakeDraft } from '../hq-today/hq-slack-intake-suggest'
import { plainSlackText } from '../hq-today/hq-slack-waiting-replies'
import { asSlackRecord, slackRequest } from './slack-request'
import { slackTextLinks, slackVenue } from './slack-intake-links'

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function mentionsOwner(text: string, owner: string): boolean {
  return text.includes(`<@${owner}>`) || text.includes(`<@${owner}|`)
}

export async function readSlackRequests({
  token,
  owner,
  since,
  name,
  isBot,
  direct
}: {
  token: string
  owner: string
  since: number
  name: (id: string) => Promise<string>
  isBot: (id: string) => Promise<boolean>
  direct?: (user: string, channel: string, root: string | null, at: number) => boolean
}): Promise<HqIntakeDraft[]> {
  // Slack's with: query can omit a first mention in a channel the owner hasn't replied in.
  const queries = direct ? [`with:<@${owner}>`, `<@${owner}>`] : [`<@${owner}>`]
  const pages = await Promise.allSettled(
    queries.map(async (query) => {
      const body = await slackRequest(token, 'search.messages', {
        query,
        sort: 'timestamp',
        sort_dir: 'desc',
        count: 50
      })
      const rows = asSlackRecord(body.messages).matches
      return Array.isArray(rows) ? rows : []
    })
  )
  const matches: unknown[] = []
  for (const page of pages) {
    if (page.status === 'fulfilled') {
      matches.push(...page.value)
    } else if (pages.every((p) => p.status === 'rejected')) {
      throw page.reason
    } else {
      console.warn('[hq-slack-intake] one Slack search failed, keeping the other results')
    }
  }
  const seen = new Set<string>()
  const drafts: HqIntakeDraft[] = []
  for (const entry of matches) {
    const match = asSlackRecord(entry)
    const channel = asString(asSlackRecord(match.channel).id)
    const ts = asString(match.ts)
    const user = asString(match.user)
    const at = Math.round(Number(ts) * 1000)
    // Why: bots and the owner's own messages (his agents post as him) are not requests to him.
    if (!channel || !ts || !user || user === owner || !Number.isFinite(at) || at < since) {
      continue
    }
    const permalink = asString(match.permalink)
    const threadTs =
      permalink && URL.canParse(permalink) ? new URL(permalink).searchParams.get('thread_ts') : null
    const raw = asString(match.text) ?? ''
    const key = hqIntakeKey({ channel, ts })
    if (seen.has(key)) {
      continue
    }
    if (direct) {
      if (channel.startsWith('D')) {
        if (!direct(user, channel, threadTs, at)) {
          continue
        }
      } else if (!/^[CG][A-Z0-9]+$/.test(channel) || !mentionsOwner(raw, owner)) {
        continue
      }
    }
    seen.add(key)
    // Why: apps (alert bots) post under a bot user, so a missing `user` alone does not catch them.
    if (match.bot_id || match.subtype === 'bot_message' || (await isBot(user))) {
      continue
    }
    if (direct && !raw.trim() && !Array.isArray(match.files)) {
      continue
    }
    drafts.push({
      channel,
      ts,
      threadTs,
      ...(direct ? { directRequest: true as const } : {}),
      author: await name(user),
      authorSlackId: user,
      venue: slackVenue(channel),
      text: plainSlackText(raw).slice(0, HQ_INTAKE_TEXT_MAX),
      links: slackTextLinks(raw),
      files: (Array.isArray(match.files) ? match.files : [])
        .map((file) => asString(asSlackRecord(file).name))
        .filter((fileName): fileName is string => fileName !== null),
      permalink,
      at,
      via: 'mention'
    })
  }

  return drafts.sort((a, b) => b.at - a.at)
}
