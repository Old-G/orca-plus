// Custom build (router feedback R5a): what Orca+ does in Slack as the owner, with his own token — the ✅
// on a message whose 👾 task is done, and a reply he approved. Slack's «not allowed» answers (a token
// from before reactions:write / chat:write, an ✅ already there) come back as a result, not a throw, so
// they never mark the reader broken: his 👾 reads go on until he reconnects Slack.
// Router v3 T1 (03.12): the 🤖 on a message a chat took by itself, and off when no chat has it any more.
// Custom build (slack-owner-post, owner 30.11): an approved agent message is posted the same way, with
// its footer in a context block, and the post's place comes back for the agent and the router.
import type {
  SlackBlock,
  SlackOwnerPosted
} from '../../shared/outgoing-approval/outgoing-slack-owner-post'
import { withSlackReader } from './slack-reader'
import { asSlackRecord, SlackApiError, slackRequest } from './slack-request'

// 'unsure': Slack did not answer (timeout, network, 5xx), so a post may have landed all the same.
// 'gone' (reactions only): the message, its thread or its channel is deleted — no retry can mark it.
export type SlackOwnerResult =
  | 'done'
  | 'no-token'
  | 'missing-scope'
  | 'already'
  | 'gone'
  | 'failed'
  | 'unsure'

// Why reactions only (V2, 18.12): three ✅ on deleted messages were retried every minute for good;
// a post keeps 'failed' so its draft shows the refusal as before.
const GONE_CODES: ReadonlySet<string> = new Set([
  'message_not_found',
  'channel_not_found',
  'thread_not_found'
])

type Request = (token: string, method: string, args: Record<string, unknown>) => Promise<unknown>

function resultOf(
  method: string,
  error: unknown
): Exclude<SlackOwnerResult, 'done' | 'no-token' | 'unsure'> {
  const code = error instanceof SlackApiError ? error.code : null
  if (code === 'missing_scope' || code === 'not_allowed_token_type') {
    return 'missing-scope'
  }
  // Router v3 T1: taking off a reaction that is not there is the same as done.
  if (code === 'already_reacted' || code === 'no_reaction') {
    return 'already'
  }
  if (code && method.startsWith('reactions.') && GONE_CODES.has(code)) {
    console.warn(`[slack-owner] ${method}: ${code}, not retried`)
    return 'gone'
  }
  console.warn(`[slack-owner] ${method} failed`, code ?? error)
  return 'failed'
}

async function asOwner(method: string, args: Record<string, unknown>, request: Request) {
  const result = await withSlackReader(async (token) => {
    try {
      await request(token, method, args)
      return 'done' as const
    } catch (error) {
      return resultOf(method, error)
    }
  }).catch(() => 'failed' as const)
  return result ?? 'no-token'
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/** The DM channel with a user: a post by user id lands there, and its result names the D… id. */
async function dmWith(token: string, user: string, request: Request): Promise<string | null> {
  let cursor: string | null = null
  // Why a bound: an owner with thousands of DMs pages a few times at most before falling back.
  for (let page = 0; page < 5; page += 1) {
    const body = asSlackRecord(
      await request(token, 'conversations.list', {
        types: 'im',
        limit: 1000,
        ...(cursor ? { cursor } : {})
      })
    )
    for (const channel of Array.isArray(body.channels) ? body.channels : []) {
      const raw = asSlackRecord(channel)
      if (raw.user === user && text(raw.id)) {
        return text(raw.id)
      }
    }
    cursor = text(asSlackRecord(body.response_metadata).next_cursor)
    if (!cursor) {
      break
    }
  }
  return null
}

export type SlackOwnerSent = { result: SlackOwnerResult; posted: SlackOwnerPosted | null }

/** The owner's ✅ on a message. */
export function slackOwnerAck(
  channel: string,
  ts: string,
  request: Request = slackRequest
): Promise<SlackOwnerResult> {
  return slackOwnerReaction(channel, ts, 'white_check_mark', true, request)
}

/** Router v3 T1: the owner's reaction `name` put on a message (`on`) or taken off it. */
export function slackOwnerReaction(
  channel: string,
  ts: string,
  name: string,
  on: boolean,
  request: Request = slackRequest
): Promise<SlackOwnerResult> {
  return asOwner(
    on ? 'reactions.add' : 'reactions.remove',
    { channel, timestamp: ts, name },
    request
  )
}

/** A message the owner approved, posted as him (into a thread when `threadTs` is set); with `blocks`
 *  `text` is what notifications show. Resolves to where it landed, with its link when Slack gives one. */
export async function slackOwnerSend(
  input: {
    channel: string
    threadTs: string | null
    text: string
    blocks?: readonly SlackBlock[]
    replyBroadcast?: boolean
  },
  request: Request = slackRequest
): Promise<SlackOwnerSent> {
  const sent = await withSlackReader(async (token): Promise<SlackOwnerSent> => {
    let body: Record<string, unknown>
    try {
      const channel = /^[UW]/.test(input.channel)
        ? ((await dmWith(token, input.channel, request).catch(() => null)) ?? input.channel)
        : input.channel
      body = asSlackRecord(
        await request(token, 'chat.postMessage', {
          channel,
          text: input.text,
          ...(input.blocks?.length ? { blocks: input.blocks } : {}),
          ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
          ...(input.threadTs && input.replyBroadcast ? { reply_broadcast: true } : {})
        })
      )
    } catch (error) {
      // Why apart: only Slack's own refusal proves nothing was posted; sending again after a lost
      // answer could post the message twice.
      if (!(error instanceof SlackApiError) || error.code.startsWith('http_5')) {
        console.warn('[slack-owner] chat.postMessage unanswered', error)
        return { result: 'unsure', posted: null }
      }
      return { result: resultOf('chat.postMessage', error), posted: null }
    }
    const channel = text(body.channel)
    const ts = text(body.ts)
    if (!channel || !ts) {
      // Why done: Slack said ok, so the message is out; only its place is unknown.
      return { result: 'done', posted: null }
    }
    const link = await Promise.resolve(
      request(token, 'chat.getPermalink', { channel, message_ts: ts })
    ).then(
      (answer) => text(asSlackRecord(answer).permalink),
      () => null
    )
    return { result: 'done', posted: { channel, ts, link } }
  }).catch((): SlackOwnerSent => ({ result: 'failed', posted: null }))
  return sent ?? { result: 'no-token', posted: null }
}

/** A message the owner approved, posted as him (into a thread when `threadTs` is set). */
export async function slackOwnerPost(
  input: { channel: string; threadTs: string | null; text: string; blocks?: readonly SlackBlock[] },
  request: Request = slackRequest
): Promise<SlackOwnerResult> {
  return (await slackOwnerSend(input, request)).result
}
