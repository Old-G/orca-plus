// Custom build (hq-waiting-reactions, owner 08.12): a person may answer the owner's question with a
// reaction alone — 👌 or 👍 on it and no text. Such a reaction from the person asked is the answer «ok»:
// it reaches the asking chat the way a text answer does, marked as a reaction.
import {
  HQ_REACTION_REPLY_MARK,
  parseSlackMessageRef,
  slackTsAt
} from '../../shared/hq-waiting-replies'
import type { PulseWaiting, PulseWaitingReply } from '../../shared/pulse-types'

export type SlackReactedMessage = {
  /** Who wrote the message; only the owner's own question can be answered by a reaction. */
  user: string | null
  text: string
  reactions: { name: string; users: string[] }[]
}

export type HqWaitingReactionApi = {
  owner: string
  /** reactions.get on one message; null when Slack has no such message. */
  reactions: (channel: string, ts: string) => Promise<SlackReactedMessage | null>
  /** The thread's messages after `oldest`, its parent among them when newer. */
  replies: (
    channel: string,
    threadTs: string,
    oldest: string
  ) => Promise<{ ts: string; user: string | null; bot: boolean }[]>
  userName: (userId: string) => Promise<string>
  permalink: (channel: string, ts: string) => Promise<string | null>
}

export type HqWaitingReactionDeps = {
  personSlackId: (personId: string) => string | null
  knownName: (slackUserId: string) => string | null
  /** Emoji names that say «ok»; empty = off. */
  agreeReactions: () => readonly string[]
}

// Why: the owner records a question right after sending it; one sent a day before is another one, and
// one sent after the waiting was recorded is a later message (a few seconds allow for clock drift).
const QUESTION_BEFORE_MS = 24 * 60 * 60_000
const QUESTION_AFTER_MS = 5_000

/** Slack sends a skin tone as `+1::skin-tone-3`; the base name is what counts. */
const baseName = (name: string): string => name.split('::')[0] ?? name

/** The owner's message that asked: a permalink names it; `slack:<channel>:<ts>` may name the thread
 *  the question was sent into, so it is the owner's one message there around the waiting's start.
 *  Null when no such message is found, or more than one — an old thread root's 👍 is not this question's answer. */
async function questionTs(
  api: HqWaitingReactionApi,
  waiting: PulseWaiting,
  place: { channel: string; ts: string },
  known: Map<string, string>
): Promise<string | null> {
  const cached = known.get(waiting.id)
  if (cached) {
    return cached
  }
  let found: string | null = null
  if (waiting.sourceRef?.trim().startsWith('https://')) {
    found = place.ts
  } else {
    const oldest = slackTsAt(waiting.createdAt - QUESTION_BEFORE_MS)
    const latest = Number(slackTsAt(waiting.createdAt + QUESTION_AFTER_MS))
    const messages = await api.replies(place.channel, place.ts, oldest)
    const asked = messages.filter((m) => !m.bot && m.user === api.owner && Number(m.ts) <= latest)
    // Codex 08.12: two of the owner's messages there — two chats may have asked in this thread, and a
    // 👍 on one is no answer to the other. The ref can't tell them apart, so none is taken.
    found = asked.length === 1 ? asked[0].ts : null
  }
  if (found) {
    known.set(waiting.id, found)
  }
  return found
}

/** The «ok» reaction on a waiting's own question, as its answer; null when there is none. Only an
 *  open waiting with no answer yet is read — a text answer, taken before or after, stays the answer. */
export async function hqWaitingReactionReply(
  deps: HqWaitingReactionDeps,
  api: HqWaitingReactionApi,
  waiting: PulseWaiting,
  plain: (text: string) => string,
  known = new Map<string, string>()
): Promise<PulseWaitingReply | null> {
  if (waiting.direction !== 'on-them' || waiting.status !== 'open' || waiting.replyTs !== null) {
    return null
  }
  const agree = new Set(deps.agreeReactions())
  const place = parseSlackMessageRef(waiting.sourceRef)
  if (agree.size === 0 || !place) {
    return null
  }
  const person = waiting.personId ? deps.personSlackId(waiting.personId) : null
  // Why: in a channel only the person asked may agree; in a DM the one other member is that person.
  if (!person && !place.channel.startsWith('D')) {
    return null
  }
  const ts = await questionTs(api, waiting, place, known)
  const message = ts ? await api.reactions(place.channel, ts) : null
  if (!ts || !message || message.user !== api.owner) {
    return null
  }
  const found = message.reactions
    .filter((reaction) => agree.has(baseName(reaction.name)))
    .flatMap((reaction) =>
      reaction.users
        .filter((user) => user !== api.owner && (person ? user === person : true))
        .map((user) => ({ user, name: baseName(reaction.name) }))
    )[0]
  if (!found) {
    return null
  }
  const author = deps.knownName(found.user) ?? (await api.userName(found.user))
  return {
    text: `${author}: :${found.name}: ${HQ_REACTION_REPLY_MARK}`,
    author,
    // Why the question's own ts: a reaction has no time of its own, and any text the person writes
    // after the question is newer, so it still comes as the answer after this one.
    ts,
    link: await api.permalink(place.channel, ts).catch(() => null),
    authorId: found.user,
    asked: plain(message.text) || null
  }
}
