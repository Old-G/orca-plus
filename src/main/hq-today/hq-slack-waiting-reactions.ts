// Custom build (hq-waiting-reactions, owner 08.12): a person may answer the owner's question with a
// reaction alone — 👌 or 👍 on it and no text. Such a reaction from the person asked is the answer «ok»:
// it reaches the asking chat the way a text answer does, marked as a reaction.
import { parseSlackMessageRef } from '../../shared/hq-waiting-replies'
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
  userName: (userId: string) => Promise<string>
  permalink: (channel: string, ts: string) => Promise<string | null>
}

export type HqWaitingReactionDeps = {
  personSlackId: (personId: string) => string | null
  knownName: (slackUserId: string) => string | null
  /** Emoji names that say «ok»; empty = off. */
  agreeReactions: () => readonly string[]
}

/** Slack sends a skin tone as `+1::skin-tone-3`; the base name is what counts. */
const baseName = (name: string): string => name.split('::')[0] ?? name

/** The «ok» reaction on a waiting's own question, as its answer; null when there is none. Only an
 *  open waiting with no answer yet is read — a text answer, taken before or after, stays the answer. */
export async function hqWaitingReactionReply(
  deps: HqWaitingReactionDeps,
  api: HqWaitingReactionApi,
  waiting: PulseWaiting,
  plain: (text: string) => string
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
  const message = await api.reactions(place.channel, place.ts)
  if (!message || message.user !== api.owner) {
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
    text: `${author}: :${found.name}: (a reaction on the question, no text)`,
    author,
    // Why the question's own ts: a reaction has no time of its own, and any text the person writes
    // after the question is newer, so it still comes as the answer after this one.
    ts: place.ts,
    link: await api.permalink(place.channel, place.ts).catch(() => null),
    authorId: found.user,
    asked: plain(message.text) || null
  }
}
