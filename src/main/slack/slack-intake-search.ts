import { hqIntakeKey, HQ_INTAKE_TEXT_MAX } from '../../shared/hq-slack-intake'
import type { HqIntakeDraft } from '../hq-today/hq-slack-intake-suggest'
import {
  HQ_DM_BURST_GAP_MS,
  hqDmThreadKey,
  type HqDmOwnerReply,
  type HqDmTalkLine
} from '../../shared/hq-dm-burst'
import { plainSlackText } from './slack-plain-text'
import { asSlackRecord, slackRequest } from './slack-request'
import { slackFooterBlockText } from './slack-footer-block'
import { HQ_CRUMB_MARK } from '../../shared/hq-router-crumb'
import { slackTextLinks, slackVenue } from './slack-intake-links'
import { hqOwnerNameSearches, hqOwnerSummaryTasks } from '../../shared/hq-meeting-summary'
import { hqCallsOwner } from '../../shared/hq-owner-address'
import { matchRoot, ownerRepliesByThread } from './slack-owner-replies'
import { slackVoiceBook } from './slack-voice-book'
import { askVoiceWords, slackMessageVoice } from './slack-voice-message'

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function mentionsOwner(text: string, owner: string): boolean {
  return text.includes(`<@${owner}>`) || text.includes(`<@${owner}|`)
}

type SentMessage = { channel: string; ts: string; at: number; text: string }

function sentMessage(match: Record<string, unknown>): SentMessage {
  return {
    channel: String(asSlackRecord(match.channel).id),
    ts: String(match.ts),
    at: Math.round(Number(match.ts) * 1000),
    text: asString(match.text) ?? ''
  }
}

// Why the text too: a message from before 24.12 carries a signature; a newer one only our send record knows.
function typedByHand(match: Record<string, unknown>, sent: SlackSearchState['ours']): boolean {
  const text = asString(match.text) ?? ''
  return (
    !match.bot_id &&
    match.subtype !== 'bot_message' &&
    !slackFooterBlockText(match) &&
    !text.includes(HQ_CRUMB_MARK) &&
    !/\b(?:via Claude|Sent using)\b/i.test(text) &&
    !sent?.(sentMessage(match))
  )
}

export type SlackSearchState = {
  windows: Map<string, { since: number; page: number }>
  partial: () => void
  /** What was said in each DM, kept across polls: an answer often comes long after its question. */
  talk?: Map<string, Map<string, HqDmTalkLine>>
  /** Our chats sent this message of the owner's. */
  ours?: (message: SentMessage) => boolean
  /** Whose answer a message our chats sent is, by its Approve; null when no send is recorded. */
  answerOf?: (message: SentMessage) => 'owner' | 'chat' | null
}

// Why: a message by name can wait, and Slack's search limit is shared with mentions and DMs.
const NAME_SEARCH_EVERY_MS = 2 * 60_000

function nameSearchDue(window: { since: number; page: number } | undefined): boolean {
  return !window || window.page > 1 || Date.now() - window.since >= NAME_SEARCH_EVERY_MS + 60_000
}

const TALK_LINES = 60
const TALK_TEXT_MAX = 4000

async function searchPages(token: string, query: string, since: number, state?: SlackSearchState) {
  const pending = state?.windows.get(query)
  const now = Date.now()
  const floor = state
    ? Math.max(now - 7 * 86400000, Math.min(since, pending?.since ?? since))
    : since
  let page = 1
  const rows: unknown[] = []
  // Keep the first page hot while older pages drain within the polling budget.
  for (let i = 0; i < 3; i++) {
    try {
      const body = await slackRequest(token, 'search.messages', {
        query,
        sort: 'timestamp',
        sort_dir: 'desc',
        count: 50,
        page
      })
      const messages = asSlackRecord(body.messages)
      const matches = messages.matches
      if (!Array.isArray(matches)) {
        throw new Error('Slack search did not return a message list.')
      }
      rows.push(...matches)
      const pages = Number(
        asSlackRecord(messages.paging).pages ?? asSlackRecord(messages.pagination).page_count
      )
      const at = Number(asSlackRecord(matches.at(-1)).ts) * 1000
      if (
        !matches.length ||
        (Number.isFinite(pages) ? page >= pages : matches.length < 50) ||
        at < floor
      ) {
        return { rows, floor, next: { since: now - 60_000, page: 1 } }
      }
      page = page === 1 ? Math.max(2, pending?.page ?? 2) : page + 1
    } catch (error) {
      state?.partial()
      if (!rows.length) {
        throw error
      }
      break
    }
  }
  return { rows, floor, next: { since: floor, page } }
}

export async function readSlackRequests({
  token,
  owner,
  since,
  name,
  isBot,
  direct,
  state,
  ownerNames = []
}: {
  /** Names a message may call the owner by instead of an @mention. */
  ownerNames?: readonly string[]
  state?: SlackSearchState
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
    queries.map((query) => searchPages(token, query, since, state))
  )
  const nameQueries = direct
    ? hqOwnerNameSearches(ownerNames).filter((query) => nameSearchDue(state?.windows.get(query)))
    : []
  // Why its own `partial`: a failed name search must not mark the owner's direct requests as unread.
  const quiet = state && { ...state, partial: () => {} }
  const namePages = await Promise.allSettled(
    nameQueries.map((query) => searchPages(token, query, since, quiet))
  )
  const matches: { entry: unknown; floor: number; late?: true; named?: true }[] = []
  for (const page of pages) {
    if (page.status === 'fulfilled') {
      const { rows, floor } = page.value
      for (const entry of rows) {
        matches.push({ entry, floor: state ? floor : since })
      }
    } else if (pages.every((p) => p.status === 'rejected')) {
      throw page.reason
    } else {
      console.warn('[hq-slack-intake] one Slack search failed, keeping the other results')
    }
  }
  for (const page of namePages) {
    if (page.status === 'fulfilled') {
      const floor = state ? page.value.floor : since
      matches.push(...page.value.rows.map((entry) => ({ entry, floor, named: true as const })))
    } else {
      console.warn('[hq-slack-intake] a search for messages naming the owner failed')
    }
  }
  // Why without a floor: the words of a voice message can come after the search has moved on.
  const late = slackVoiceBook()?.late() ?? []
  matches.push(...late.map((entry) => ({ entry, floor: 0, late: true as const })))
  // Why: with the owner's threads unread, a message they already answered looks new.
  const repliesRead = pages[0].status === 'fulfilled'
  const answered = ownerRepliesByThread(
    matches,
    owner,
    (match) => state?.answerOf?.(sentMessage(match)) !== 'chat'
  )
  const seen = new Set<string>()
  const drafts: HqIntakeDraft[] = []
  const unheard: { lane: string; at: number }[] = []
  // Only the intake uses this context to check whether a specific message was answered.
  const ownerReplies = new Map<string, HqDmOwnerReply[]>()
  const talk = state?.talk ?? new Map<string, Map<string, HqDmTalkLine>>()
  if (state) {
    state.talk = talk
  }
  for (const { entry, floor, late: old, named } of matches) {
    const match = asSlackRecord(entry)
    const channel = asString(asSlackRecord(match.channel).id)
    const ts = asString(match.ts)
    const user = asString(match.user)
    const at = Math.round(Number(ts) * 1000)
    const permalink = asString(match.permalink)
    const root = matchRoot(match)
    const threadTs = root === ts ? null : root
    if (named && (!channel || slackVenue(channel) === 'dm')) {
      continue
    }
    // Why below the floor too, and his agents' posts: the question may be older than the poll's window.
    if (direct && channel && ts && user && Number.isFinite(at) && slackVenue(channel) === 'dm') {
      const lines = talk.get(channel) ?? new Map<string, HqDmTalkLine>()
      const { words, files } = slackMessageVoice(match)
      const text =
        (words ?? plainSlackText(asString(match.text) ?? '')).slice(-TALK_TEXT_MAX) +
        (files.length ? '\n[file]' : '')
      const mine = user === owner
      const hand = mine && typedByHand(match, state?.ours)
      lines.set(ts, { ts, at, root: threadTs, mine, ...(hand ? { hand } : {}), text })
      talk.set(channel, lines)
    }
    if (direct && channel && user === owner && Number.isFinite(at) && at >= floor) {
      const venue = slackVenue(channel)
      // Why (Codex R1): a G-id may be a private channel — only a one-to-one DM counts. Why the root
      // (Codex 18.12): a reply in one thread answers that thread only.
      const sent = venue === 'dm' ? state?.answerOf?.(sentMessage(match)) : null
      const his = sent ? sent === 'owner' : !match.bot_id && match.subtype !== 'bot_message'
      if (venue === 'dm' && ts && his) {
        const replies = ownerReplies.get(channel) ?? []
        replies.push({
          at,
          root: threadTs,
          text: plainSlackText(asString(match.text) ?? '').slice(0, HQ_INTAKE_TEXT_MAX)
        })
        ownerReplies.set(channel, replies)
      }
    }
    // Why: bots and the owner's own messages (his agents post as him) are not requests to him.
    if (!channel || !ts || !user || user === owner || !Number.isFinite(at) || at < floor) {
      continue
    }
    const raw = asString(match.text) ?? ''
    const key = hqIntakeKey({ channel, ts })
    if (seen.has(key)) {
      continue
    }
    const inChannel = direct && !channel.startsWith('D')
    const tasks = inChannel
      ? hqOwnerSummaryTasks(plainSlackText(raw), [...ownerNames, `<@${owner}>`])
      : []
    // Why later: in a thread he has usually written before, and that answers nothing said after it.
    const called =
      inChannel &&
      (answered.get(`${channel}:${root ?? ts}`) ?? 0) <= at &&
      hqCallsOwner(plainSlackText(raw), ownerNames)
    if (direct) {
      if (channel.startsWith('D')) {
        if (!direct(user, channel, threadTs, at)) {
          continue
        }
      } else if (
        !/^[CG][A-Z0-9]+$/.test(channel) ||
        !(
          mentionsOwner(raw, owner) ||
          (repliesRead && (called || (tasks.length && !answered.has(`${channel}:${ts}`))))
        )
      ) {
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
    // Why not even as a file: a card that took it in could be sent, and its words would come too late.
    if (askVoiceWords(match, channel, { keep: true }) !== 'done') {
      unheard.push({ lane: `${hqDmThreadKey(channel, threadTs)}|${user}`, at })
      continue
    }
    const { voiceOnly, spoken, files, note } = slackMessageVoice(match)
    drafts.push({
      channel,
      ts,
      threadTs,
      ...(direct ? { directRequest: true as const } : {}),
      author: await name(user),
      authorSlackId: user,
      venue: slackVenue(channel),
      text: voiceOnly ? (spoken ?? '') : plainSlackText(raw).slice(0, HQ_INTAKE_TEXT_MAX),
      ...(tasks.length ? { ownerTasks: tasks } : {}),
      links: slackTextLinks(raw),
      files,
      ...(note ? { voiceNote: note } : {}),
      // Why his card only: his answer to it may be older than this search reads.
      ...(old && direct ? { ownerSpoke: true as const } : {}),
      permalink,
      at,
      via: 'mention'
    })
  }

  pages.forEach((page, i) => {
    if (page.status === 'fulfilled') {
      state?.windows.set(queries[i], page.value.next)
    }
  })
  namePages.forEach((page, i) => {
    if (page.status === 'fulfilled') {
      state?.windows.set(nameQueries[i], page.value.next)
    }
  })
  slackVoiceBook()?.lateRead(late)
  for (const [channel, lines] of talk) {
    const newest = [...lines.values()].toSorted((a, b) => a.at - b.at).slice(-TALK_LINES)
    talk.set(channel, new Map(newest.map((line) => [line.ts, line])))
  }
  for (const draft of drafts) {
    const lane = `${hqDmThreadKey(draft.channel, draft.threadTs)}|${draft.authorSlackId}`
    // Why his card only: what is still unheard beside it may change what it asks.
    if (
      draft.directRequest &&
      unheard.some((v) => v.lane === lane && Math.abs(v.at - draft.at) <= HQ_DM_BURST_GAP_MS)
    ) {
      draft.ownerSpoke = true
    }
    const lines = draft.directRequest && talk.get(draft.channel)
    if (lines) {
      draft.talk = [...lines.values()]
    }
    const replies = ownerReplies.get(draft.channel)
    if (replies) {
      draft.ownerReplies = replies
    }
  }
  return drafts.sort((a, b) => b.at - a.at)
}
