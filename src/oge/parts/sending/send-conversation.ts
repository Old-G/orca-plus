import {
  field,
  inputText,
  num
} from '../../../main/orca-plus/outgoing-approval/outgoing-sent-fields'
import { hqPlaceKey } from '../../../shared/hq-ledger'
import { parseSlackMessageRef, parseSlackThreadRef } from '../../../shared/hq-waiting-replies'
import {
  mcpToolTokens,
  parseMcpToolName
} from '../../../shared/outgoing-approval/outgoing-mcp-rules'
import type { SendReceipt } from './fake-sender'
import type { SendCall } from './send-request'

export type SendConversation = { conversation_key: string; thread_ref: string | null }

const SLACK_CHANNEL = /^[CDG][A-Z0-9]+$/
const SLACK_TS = /^\d+\.\d+$/

function slackKey(input: SendCall['toolInput'], receipt: SendReceipt | null): string | null {
  const linked = parseSlackThreadRef(receipt?.url)
  const own = parseSlackMessageRef(receipt?.url)?.ts
  const channel = linked?.channel ?? inputText(input, 'channel_id', 'channel')?.trim()
  // Why the call before the bare link: a permalink to a reply may leave its thread out.
  const thread = [
    linked?.threadTs === own ? null : linked?.threadTs,
    inputText(input, 'thread_ts')?.trim(),
    own,
    receipt?.externalId
  ].find((ts) => ts && SLACK_TS.test(ts))
  return channel && SLACK_CHANNEL.test(channel) && thread ? `slack:${channel}:${thread}` : null
}

function clickUpKey(input: SendCall['toolInput'], verbs: readonly string[]): string | null {
  if (!verbs.includes('comment') || verbs.includes('chat')) {
    return null
  }
  const onTask = (inputText(input, 'entity_type') ?? 'task') === 'task'
  const task = inputText(input, 'task_id') ?? (onTask ? inputText(input, 'entity_id') : null)
  return task ? `clickup:${task.trim()}` : null
}

function gitLabKey(input: SendCall['toolInput'], verbs: readonly string[]): string | null {
  const project = inputText(
    input,
    'project_id',
    'project',
    'project_path',
    'path_with_namespace'
  )?.trim()
  const onMr = verbs.includes('mr') || verbs.includes('mrs') || verbs.includes('merge')
  const iid =
    num(field(input, 'merge_request_iid')) ??
    num(field(input, 'mr_iid')) ??
    (onMr ? num(field(input, 'iid')) : null)
  return project?.includes('/') && iid ? `gitlab:${project}!${iid}` : null
}

function keyOf(call: SendCall, receipt: SendReceipt | null): string | null {
  const mcp = parseMcpToolName(call.toolName)
  const verbs = mcp ? mcpToolTokens(mcp.tool) : []
  if (verbs.includes('draft') || verbs.includes('schedule')) {
    return null // nobody can answer it yet
  }
  if (mcp && /slack/i.test(mcp.server)) {
    return slackKey(call.toolInput, receipt)
  }
  const linked = hqPlaceKey(receipt?.url)
  if (mcp && /clickup/i.test(mcp.server)) {
    // Why the call first: a link may hold the task's other id, and Orca+ files a comment under this one.
    return clickUpKey(call.toolInput, verbs) ?? linked
  }
  return linked ?? (mcp && /gitlab/i.test(mcp.server) ? gitLabKey(call.toolInput, verbs) : null)
}

/** Where the letter landed, under the key Orca+ gives that place. Null when neither the receipt nor the call
 *  names it: a wrong place would bring somebody else's answers. */
export function conversationOf(
  call: SendCall,
  receipt: SendReceipt | null
): SendConversation | null {
  const key = keyOf(call, receipt)
  return key
    ? { conversation_key: key, thread_ref: key.split(':').slice(2).join(':') || null }
    : null
}
