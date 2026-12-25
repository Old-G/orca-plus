// Custom build (hq-request-ledger): the Slack read the request ledger makes with the owner's token —
// one search over his DMs and the threads he takes part in.
import type { HqSlackLedgerMessage, HqSlackLedgerReadApi } from '../hq-today/hq-slack-ledger-reader'
import { hqOwnerNameSearches, hqOwnerSummaryTasks } from '../../shared/hq-meeting-summary'
import { plainSlackText } from './slack-plain-text'
import { withSlackFooterBlock } from './slack-footer-block'
import { asSlackRecord, isSlackAuthError, SlackApiError, slackRequest } from './slack-request'

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

const LEDGER_PAGE = 100
const LEDGER_PAGES = 5
/** Custom build (hq-ledger-context): a thread read whole keeps its newest replies past this many. */
const THREAD_LIMIT = 200

/**
 * Custom build (hq-ledger-context, owner 03.11: «I forwarded him a thread from #lh-bugs-and-support —
 * it should have looked at what I forwarded and where from»): a shared or forwarded message rides as an
 * attachment the plain text leaves out; its author, channel and words join the text the model reads.
 */
export function slackSharedText(entry: Record<string, unknown>): string {
  const attachments = Array.isArray(entry.attachments) ? entry.attachments : []
  return attachments
    .flatMap((value) => {
      const attachment = asSlackRecord(value)
      const text = asString(attachment.text) ?? asString(attachment.fallback)
      if (!text || (!attachment.is_share && !attachment.from_url && !attachment.is_msg_unfurl)) {
        return []
      }
      const who = asString(attachment.author_name) ?? asString(attachment.author_subname)
      const where = asString(attachment.channel_name)
      const link = asString(attachment.from_url)
      return [
        `↪ ${who ?? 'someone'}${where ? ` in #${where}` : ''}${link ? ` (${link})` : ''}: ${plainSlackText(text)}`
      ]
    })
    .join('\n')
}

function withShared(text: string, entry: Record<string, unknown>): string {
  const shared = slackSharedText(entry)
  return shared ? `${text}\n${shared}`.trim() : text
}

/** `after:` takes a day; the day before `since` (local) keeps Slack's own time zone out of it. */
function searchDayBefore(since: number): string {
  const day = new Date(since - 24 * 60 * 60_000)
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
}

/** Custom build (hq-request-ledger): every message in the owner's DMs, in the threads he takes part
 *  in (`with:` himself) and that @mention him, his own included, newest first. */
export function createSlackLedgerApi(
  token: string,
  owner: string,
  name: (userId: string) => Promise<string>,
  isBot: (userId: string) => Promise<boolean>,
  ownerNames: readonly string[] = []
): HqSlackLedgerReadApi {
  return {
    owner,
    name,
    withOwner: async (since) => {
      // Why both: `with:` holds DMs and threads, but a channel post that @mentions the owner (a
      // meeting's summary with his part) is in neither until someone answers in its thread.
      const found = new Map<string, HqSlackLedgerMessage>()
      const named = hqOwnerNameSearches(ownerNames)
      for (const query of [`with:<@${owner}>`, `<@${owner}>`, ...named]) {
        let messages: HqSlackLedgerMessage[] = []
        try {
          messages = await search(query, since)
        } catch (error) {
          // Why: one query failing must not drop what the other read; a dead token fails both.
          if (
            isSlackAuthError(error) ||
            (error instanceof SlackApiError && error.code === 'missing_scope')
          ) {
            throw error
          }
          console.warn(`[hq-slack-ledger] search «${query}» failed:`, error)
        }
        for (const message of messages) {
          // Why: a name alone is often talk about the owner; only a summary with their task is to them.
          if (named.includes(query) && (message.dm || !message.ownerTasks)) {
            continue
          }
          found.set(`${message.channel}:${message.ts}`, message)
        }
      }
      return [...found.values()].sort((a, b) => Number(b.ts) - Number(a.ts))
    },
    // Custom build (hq-ledger-context, owner 03.11): a thread the owner was pulled into is read whole,
    // root first, so its conversation is the talk and not the one line that found it.
    thread: async (channel, threadTs, dm) => {
      const body = await slackRequest(token, 'conversations.replies', {
        channel,
        ts: threadTs,
        limit: THREAD_LIMIT
      })
      const messages = Array.isArray(body.messages) ? body.messages : []
      return await Promise.all(
        messages.map((entry) => ledgerMessage(asSlackRecord(entry), channel, dm, threadTs))
      ).then((read) => read.filter((message): message is HqSlackLedgerMessage => message !== null))
    },
    // Custom build (ship review 09.12): the router's send-time recheck must see the whole thread — a task
    // named on a later page counts. Pages are not one snapshot (an edit to page one while page two is read
    // is missed), so a thread past one page is incomplete (null) and its message stays on the card. Texts
    // only (ship review 09.12 r4): no author lookup may stretch the time between Slack's snapshot and the
    // checks that follow it. Every marked ts must be in the snapshot (ship review 09.12 r5): its text as
    // Slack has it now decides, and a message deleted or outside this thread sends nothing.
    threadTextsComplete: async (channel, threadTs, markedTs = []) => {
      const body = await slackRequest(token, 'conversations.replies', {
        channel,
        ts: threadTs,
        limit: THREAD_LIMIT
      })
      const meta = asSlackRecord(body.response_metadata)
      if (body.has_more === true || (typeof meta.next_cursor === 'string' && meta.next_cursor)) {
        return null
      }
      const entries = (Array.isArray(body.messages) ? body.messages : [])
        .map((entry) => asSlackRecord(entry))
        .filter((entry) => asString(entry.ts) !== null)
      const byTs = new Map(entries.map((entry) => [asString(entry.ts), ledgerText(entry)]))
      const marked = markedTs.map((ts) => byTs.get(ts))
      if (marked.some((text) => text === undefined)) {
        return null
      }
      return {
        texts: entries.map((entry) => ledgerText(entry)),
        marked: marked.filter((text): text is string => text !== undefined)
      }
    },
    // Custom build (hq-ledger-context): the DM lines before a new talk, for understanding it.
    dmBefore: async (channel, beforeTs, since, limit) => {
      const body = await slackRequest(token, 'conversations.history', {
        channel,
        latest: beforeTs,
        oldest: (since / 1000).toFixed(6),
        inclusive: false,
        limit
      })
      const messages = Array.isArray(body.messages) ? body.messages : []
      const read = await Promise.all(
        messages.map((entry) => ledgerMessage(asSlackRecord(entry), channel, true, null))
      )
      return read
        .filter((message): message is HqSlackLedgerMessage => message !== null)
        .sort((a, b) => Number(a.ts) - Number(b.ts))
    }
  }

  function summaryTasks(raw: string): { ownerTasks?: true } {
    return hqOwnerSummaryTasks(raw, ownerNames).length ? { ownerTasks: true } : {}
  }

  /** A message's text as the ledger shows it: plain, with its footer block and any forward. */
  function ledgerText(entry: Record<string, unknown>): string {
    return withShared(
      withSlackFooterBlock(plainSlackText(asString(entry.text) ?? ''), entry),
      entry
    )
  }

  async function ledgerMessage(
    entry: Record<string, unknown>,
    channel: string,
    dm: boolean,
    threadTs: string | null
  ): Promise<HqSlackLedgerMessage | null> {
    const ts = asString(entry.ts)
    if (!ts) {
      return null
    }
    const user = asString(entry.user)
    const raw = asString(entry.text) ?? ''
    return {
      channel,
      ts,
      threadTs: asString(entry.thread_ts) ?? threadTs,
      user,
      text: ledgerText(entry),
      rawText: raw,
      ...summaryTasks(raw),
      permalink: null,
      dm,
      bot:
        Boolean(entry.bot_id) ||
        entry.subtype === 'bot_message' ||
        (user !== null && user !== owner && (await isBot(user)))
    }
  }

  async function search(query: string, since: number): Promise<HqSlackLedgerMessage[]> {
    const found: HqSlackLedgerMessage[] = []
    for (let page = 1; page <= LEDGER_PAGES; page += 1) {
      const body = await slackRequest(token, 'search.messages', {
        query: `${query} after:${searchDayBefore(since)}`,
        sort: 'timestamp',
        sort_dir: 'desc',
        count: LEDGER_PAGE,
        page
      })
      const messages = asSlackRecord(body.messages)
      const matches = Array.isArray(messages.matches) ? messages.matches : []
      let older = false
      for (const entry of matches) {
        const match = asSlackRecord(entry)
        const channel = asSlackRecord(match.channel)
        const id = asString(channel.id)
        const ts = asString(match.ts)
        if (!id || !ts) {
          continue
        }
        if (Number(ts) * 1000 < since) {
          older = true
          break
        }
        const user = asString(match.user)
        const raw = asString(match.text) ?? ''
        const permalink = asString(match.permalink)
        let threadTs: string | null = null
        try {
          threadTs = permalink ? new URL(permalink).searchParams.get('thread_ts') : null
        } catch {
          threadTs = null
        }
        found.push({
          channel: id,
          ts,
          threadTs,
          user,
          text: withShared(withSlackFooterBlock(plainSlackText(raw), match), match),
          rawText: raw,
          ...summaryTasks(raw),
          permalink,
          dm: channel.is_im === true || channel.is_mpim === true || id.startsWith('D'),
          bot:
            Boolean(match.bot_id) ||
            match.subtype === 'bot_message' ||
            (user !== null && user !== owner && (await isBot(user)))
        })
      }
      const pages = Number(asSlackRecord(messages.paging).pages) || 1
      if (older || page >= pages) {
        break
      }
    }
    return found
  }
}
