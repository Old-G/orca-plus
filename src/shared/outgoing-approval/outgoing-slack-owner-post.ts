// Custom build (slack-owner-post, owner 30.11): an approved Slack message Orca+ posts itself with the
// owner's token — the text as a markdown block and the footer as a context block under it, small and
// grey — instead of the agent's Slack tool, which adds the footer in italics and Slack's «Sent using
// @Claude». Only the plain send qualifies; anything else keeps the agent's call.
import type { OutgoingDraftCall } from './outgoing-action'
import { parseMcpToolName } from './outgoing-mcp-rules'
import { outgoingWaitingFollowUp } from './outgoing-waiting-prompt'

/** Slack's cumulative limit for markdown blocks in one message. */
export const SLACK_MARKDOWN_BLOCK_MAX = 12_000

// Why a closed list: an input we do not understand (a draft, a file) must not lose its meaning.
const SEND_INPUT_KEYS = new Set(['channel_id', 'message', 'thread_ts', 'reply_broadcast'])
const CHANNEL = /^[CDGUW][A-Z0-9]{6,}$/
const SLACK_TS = /^\d{9,}\.\d+$/
const MD_LINK = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g

export type SlackBlock = Record<string, unknown>

export type SlackOwnerPostPlan = {
  /** A channel id, or a user id for a DM. */
  channel: string
  threadTs: string | null
  /** The notification and fallback text: the message without the footer. */
  text: string
  blocks: SlackBlock[]
  replyBroadcast: boolean
}

export type SlackOwnerPosted = { channel: string; ts: string; link: string | null }

/** True for the agent's plain Slack send — the call Orca+ can post itself on Approve. */
export function isSlackOwnerPostable(call: OutgoingDraftCall | null | undefined): boolean {
  const mcp = call ? parseMcpToolName(call.toolName) : null
  if (!call || !mcp || !/slack/i.test(mcp.server) || mcp.tool !== 'slack_send_message') {
    return false
  }
  const input = call.toolInput
  return (
    call.editField === 'message' &&
    Object.keys(input).every((key) => SEND_INPUT_KEYS.has(key)) &&
    typeof input.channel_id === 'string' &&
    CHANNEL.test(input.channel_id) &&
    (input.thread_ts === undefined || typeof input.thread_ts === 'string') &&
    (input.reply_broadcast === undefined || typeof input.reply_broadcast === 'boolean')
  )
}

function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The footer in Slack's mrkdwn: `[DEV-1](url)` becomes a Slack link, the rest is escaped. */
export function slackFooterMrkdwn(footer: string): string {
  let out = ''
  let last = 0
  for (const match of footer.matchAll(MD_LINK)) {
    out += escapeMrkdwn(footer.slice(last, match.index))
    out += `<${match[2]}|${escapeMrkdwn(match[1]).replace(/\|/g, '/')}>`
    last = match.index + match[0].length
  }
  return out + escapeMrkdwn(footer.slice(last))
}

/** What Orca+ posts for an approved send; null when the agent's own call should send it. */
export function slackOwnerPostPlan(
  call: OutgoingDraftCall | null | undefined,
  body: string,
  footer: string | null,
  threadTs: string | null = null
): SlackOwnerPostPlan | null {
  if (!call || !isSlackOwnerPostable(call)) {
    return null
  }
  const text = body.trimEnd()
  if (!text.trim() || text.length > SLACK_MARKDOWN_BLOCK_MAX) {
    return null
  }
  const thread =
    threadTs ?? (typeof call.toolInput.thread_ts === 'string' ? call.toolInput.thread_ts : null)
  if (thread !== null && !SLACK_TS.test(thread)) {
    return null
  }
  // Why: a text that already carries this footer (moved here with it) gets no second one.
  const ref = footer ? /ref [0-9a-z]{6}\b/.exec(footer)?.[0] : null
  const withFooter = footer && !(ref && text.includes(ref)) ? footer : null
  return {
    channel: String(call.toolInput.channel_id),
    threadTs: thread,
    text,
    blocks: [
      { type: 'markdown', text },
      ...(withFooter
        ? [{ type: 'context', elements: [{ type: 'mrkdwn', text: slackFooterMrkdwn(withFooter) }] }]
        : [])
    ],
    replyBroadcast: call.toolInput.reply_broadcast === true
  }
}

/** The result the Slack tool itself would have returned, so the agent's next steps read it as usual. */
export function slackOwnerPostResult(posted: SlackOwnerPosted): string {
  return JSON.stringify({
    ...(posted.link ? { message_link: posted.link } : {}),
    message_context: { message_ts: posted.ts, channel_id: posted.channel }
  })
}

/** What the agent hears instead of its call's result: sent, by whom, and the result to go on with. */
export function slackOwnerPostReply(
  call: OutgoingDraftCall,
  posted: SlackOwnerPosted,
  threadTs: string | null
): string {
  const followUp = outgoingWaitingFollowUp(
    { ...call, toolInput: { ...call.toolInput, thread_ts: threadTs ?? posted.ts } },
    posted.channel
  )
  return [
    'Sent. The user approved this Slack message in the Orca+ bell, and Orca+ posted it in Slack as the user itself,',
    'so this tool call did not run. This is not an error: do not send the message again.',
    'The result, as the Slack tool returns it:',
    slackOwnerPostResult(posted),
    ...(followUp ? ['', followUp] : [])
  ].join('\n')
}
