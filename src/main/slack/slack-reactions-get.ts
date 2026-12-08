// Custom build (hq-waiting-reactions): reactions.get on one message, shaped for the waiting reader.
import type { SlackReactedMessage } from '../hq-today/hq-slack-waiting-reactions'
import { asSlackRecord, SlackApiError, slackRequest } from './slack-request'

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** Who wrote the message, its text, and who put which emoji on it; null when it is gone. */
export async function readSlackReactions(
  token: string,
  channel: string,
  ts: string
): Promise<SlackReactedMessage | null> {
  let body: Record<string, unknown>
  try {
    body = await slackRequest(token, 'reactions.get', { channel, timestamp: ts, full: true })
  } catch (error) {
    if (error instanceof SlackApiError && error.code === 'message_not_found') {
      return null
    }
    throw error
  }
  const message = asSlackRecord(body.message)
  if (!asString(message.ts)) {
    return null
  }
  return {
    user: asString(message.user),
    text: asString(message.text) ?? '',
    reactions: (Array.isArray(message.reactions) ? message.reactions : []).flatMap((entry) => {
      const raw = asSlackRecord(entry)
      const name = asString(raw.name)
      const users = Array.isArray(raw.users)
        ? raw.users.filter((user): user is string => typeof user === 'string')
        : []
      return name ? [{ name, users }] : []
    })
  }
}
