// Custom build (outgoing-venue): a ClickUp comment, whoever it tags. One that notifies nobody has no card
// (outgoing-clickup-text-rules), except in a chat the owner moved a message of.
import type { OutgoingAction } from './outgoing-action'
import {
  classifyMcpCall,
  innerCalls,
  parseMcpToolName,
  type McpToolName
} from './outgoing-mcp-rules'

const WRITES_COMMENT = /(?:create|add|post|update|edit|reply)_(?:\w+_)?comment/
const TEXT_KEYS = ['comment_text', 'comment', 'text', 'content', 'markdown', 'body', 'message']

/** The card such a call would get, or null when it writes no ClickUp comment. */
export function clickUpCommentAction(toolName: string, toolInput: unknown): OutgoingAction | null {
  const mcp = parseMcpToolName(toolName)
  return mcp && mcpComment(mcp, toolInput)
}

function mcpComment(name: McpToolName, input: unknown): OutgoingAction | null {
  if (
    /clickup/i.test(`${name.server} ${name.tool}`) &&
    WRITES_COMMENT.test(name.tool) &&
    TEXT_KEYS.some((key) => Boolean(input && typeof input === 'object' && Reflect.get(input, key)))
  ) {
    // Why notify_all: the rules hold a comment that reaches somebody, so they build the same card.
    return classifyMcpCall(name, { ...(input as Record<string, unknown>), notify_all: true })
  }
  for (const call of innerCalls(name, input)) {
    const action = mcpComment(call.name, call.input)
    if (action) {
      return { ...action, editField: null }
    }
  }
  return null
}
