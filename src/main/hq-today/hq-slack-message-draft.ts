// Custom build (hq-router): one Slack message, read with the owner's token, as a card's draft — a pasted
// link's card (hq-router T4) and the card of a message a chat took by itself (hq-ai-marks card, 10.12).
import { withSlackReader } from '../slack/slack-reader'
import {
  createSlackReadApi,
  slackTextLinks,
  type SlackReaderCache
} from '../slack/slack-reader-api'
import { createSlackLedgerApi } from '../slack/slack-ledger-api'
import type { HqIntakeDraft } from './hq-slack-intake-suggest'

/** The message at `channel`/`ts` (in the thread `threadTs`, null at the top level); null when there is no
 *  reader token or it could not be read. */
export async function readHqSlackMessageDraft(
  cache: SlackReaderCache,
  link: { channel: string; ts: string; threadTs: string | null }
): Promise<HqIntakeDraft | null> {
  const read = await withSlackReader(async (token, owner) => {
    const names = createSlackReadApi(token, owner, cache)
    const api = createSlackLedgerApi(
      token,
      owner,
      async (userId) => names.userName(userId),
      (userId) => names.isBot(userId)
    )
    const root = link.threadTs ?? link.ts
    const messages = (await api.thread?.(link.channel, root, link.channel.startsWith('D'))) ?? []
    const message = messages.find((entry) => entry.ts === link.ts)
    return message
      ? { message, author: message.user ? await names.userName(message.user) : null }
      : null
  }).catch(() => null)
  if (!read) {
    return null
  }
  const { message } = read
  return {
    channel: message.channel,
    ts: message.ts,
    threadTs: message.threadTs,
    author: read.author ?? 'Someone',
    authorSlackId: message.user,
    venue: message.dm ? (message.channel.startsWith('G') ? 'group' : 'dm') : 'channel',
    text: message.text,
    links: slackTextLinks(message.rawText),
    files: [],
    permalink: message.permalink,
    at: Math.round(Number(message.ts) * 1000)
  }
}
