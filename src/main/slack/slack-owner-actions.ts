// Custom build (router feedback R5a): what Orca+ does in Slack as the owner, with his own token — the ✅
// on a message whose 👾 task is done, and a reply he approved. Slack's «not allowed» answers (a token
// from before reactions:write / chat:write, an ✅ already there) come back as a result, not a throw, so
// they never mark the reader broken: his 👾 reads go on until he reconnects Slack.
import { withSlackReader } from './slack-reader'
import { SlackApiError, slackRequest } from './slack-request'

export type SlackOwnerResult = 'done' | 'no-token' | 'missing-scope' | 'already' | 'failed'

type Request = (token: string, method: string, args: Record<string, unknown>) => Promise<unknown>

async function asOwner(method: string, args: Record<string, unknown>, request: Request) {
  const result = await withSlackReader(async (token) => {
    try {
      await request(token, method, args)
      return 'done' as const
    } catch (error) {
      const code = error instanceof SlackApiError ? error.code : null
      if (code === 'missing_scope' || code === 'not_allowed_token_type') {
        return 'missing-scope' as const
      }
      if (code === 'already_reacted') {
        return 'already' as const
      }
      console.warn(`[slack-owner] ${method} failed`, code ?? error)
      return 'failed' as const
    }
  }).catch(() => 'failed' as const)
  return result ?? 'no-token'
}

/** The owner's ✅ on a message. */
export function slackOwnerAck(
  channel: string,
  ts: string,
  request: Request = slackRequest
): Promise<SlackOwnerResult> {
  return asOwner('reactions.add', { channel, timestamp: ts, name: 'white_check_mark' }, request)
}

/** A message the owner approved, posted as him (into a thread when `threadTs` is set). */
export function slackOwnerPost(
  input: { channel: string; threadTs: string | null; text: string },
  request: Request = slackRequest
): Promise<SlackOwnerResult> {
  return asOwner(
    'chat.postMessage',
    {
      channel: input.channel,
      text: input.text,
      ...(input.threadTs ? { thread_ts: input.threadTs } : {})
    },
    request
  )
}
