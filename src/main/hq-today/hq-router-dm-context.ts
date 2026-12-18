// Custom build (router DM burst, owner 18.12): the author's DM with the owner over the last 24 h, read from
// Slack with the owner's token (conversations.history through the ledger's dmBefore), as the model's context.
import { withSlackReader } from '../slack/slack-reader'
import { createSlackReadApi, type SlackReaderCache } from '../slack/slack-reader-api'
import { createSlackLedgerApi } from '../slack/slack-ledger-api'

export const HQ_ROUTER_DM_CONTEXT_MS = 24 * 60 * 60_000
export const HQ_ROUTER_DM_CONTEXT_LINES = 40

/** The owner's own lines read «Me»: the model is told so. */
export const HQ_ROUTER_DM_OWNER = 'Me'

/** «Name: text» lines of the DM, oldest first; null with no reader, empty for no messages. */
export function readHqRouterDmContext(
  cache: SlackReaderCache,
  channel: string,
  now: number
): Promise<string[] | null> {
  return withSlackReader(async (token, owner) => {
    const names = createSlackReadApi(token, owner, cache)
    const api = createSlackLedgerApi(
      token,
      owner,
      async (userId) => names.userName(userId),
      (userId) => names.isBot(userId)
    )
    const messages =
      (await api.dmBefore?.(
        channel,
        (now / 1000).toFixed(6),
        now - HQ_ROUTER_DM_CONTEXT_MS,
        HQ_ROUTER_DM_CONTEXT_LINES
      )) ?? []
    const lines: string[] = []
    for (const message of messages) {
      if (message.bot || !message.user || !message.text.trim()) {
        continue
      }
      const who = message.user === owner ? HQ_ROUTER_DM_OWNER : await names.userName(message.user)
      lines.push(`${who}: ${message.text.replace(/\s+/g, ' ').trim()}`)
    }
    return lines
  })
}
