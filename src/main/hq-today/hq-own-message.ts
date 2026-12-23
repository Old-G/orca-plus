// Custom build (router T1b, owner 23.12 «роутер ловит наши же сообщения»): one check «is it ours» for every
// source — a message the owner, our agents or our service accounts wrote is not an incoming request.
// Why ids only: an agent writes under the owner's account and a person may quote our words, so text proves
// nothing. An author nobody read, or a bot not named as ours, is never «ours»: the card stays.
import { hqIsExternalChannel, type HqExternalChannel } from '../../shared/hq-intake-external'

export type HqSaid = {
  /** The Slack channel, or `clickup` / `gitlab` / `gmail`. */
  channel: string
  /** The message, or every part of an answer that came in several; none when only the author is known. */
  ts: readonly string[]
  /** The service's id of the author (GitLab: the username); null when it was not read. */
  authorId: string | null
}

export type HqOwnMessageDeps = {
  /** One of our chats sent it — the send log. */
  sent: (channel: string, ts: string) => boolean
  /** The owner put his 👾 / 🆕 on it. */
  marked: (channel: string, ts: string) => boolean
  /** The owner's id and our service accounts' in the service, lower case. */
  accounts: (service: 'slack' | HqExternalChannel) => Promise<ReadonlySet<string>>
}

export type HqOwnMessage = (said: HqSaid) => Promise<boolean>

export function hqOwnMessage(deps: HqOwnMessageDeps): HqOwnMessage {
  return async ({ channel, ts, authorId }) => {
    if (ts.some((part) => deps.marked(channel, part))) {
      return false
    }
    if (ts.length > 0 && ts.every((part) => deps.sent(channel, part))) {
      return true
    }
    if (!authorId) {
      return false
    }
    const service = hqIsExternalChannel(channel) ? channel : 'slack'
    return (await deps.accounts(service).catch(() => null))?.has(authorId.toLowerCase()) ?? false
  }
}

/** A `--source` link to a whole task or page names no message: the words are our agent's own. */
export function hqNamesNoMessage(ts: string): boolean {
  return /^(?:task|page):/.test(ts)
}
