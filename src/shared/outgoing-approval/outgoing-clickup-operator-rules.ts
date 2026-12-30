// Custom build (outgoing-approval): ClickUp's generic operator tool runs any `<model>.<operator>` pair,
// so the same holds apply to what it is asked to run: deletes, merges, chat messages, task text rewrites.

import type { OutgoingHoldClass } from './outgoing-action'
import { namesAudience } from './outgoing-mcp-audience'

// Why: a merge folds the source tasks into the target and removes them.
const DESTRUCTIVE_OPERATORS = new Set(['delete', 'delete_many', 'merge'])

const TASK_TEXT_KEY = /^(?:name|description|markdown_description|markdown_content)$/

function field(input: unknown, key: string): unknown {
  return input && typeof input === 'object' ? Reflect.get(input, key) : undefined
}

function namesTaskText(body: unknown): boolean {
  if (Array.isArray(body)) {
    return body.some(namesTaskText)
  }
  if (!body || typeof body !== 'object') {
    return false
  }
  return Object.entries(body).some(
    ([key, value]) => TASK_TEXT_KEY.test(key) || namesTaskText(value)
  )
}

// Why: models whose delete takes one object; any other model (a list, folder, space, doc…) holds a container.
const SINGLE_OBJECT_MODELS =
  /^(?:task|comment|task_comment|reply|reminder|time_entry|channel_follower|tag)$/

/** The class of a held ClickUp operator call; null when nothing holds it. */
export function clickUpOperatorHold(
  server: string,
  tool: string,
  input: unknown
): OutgoingHoldClass | null {
  if (!/clickup/i.test(server) || tool !== 'clickup_execute_operator') {
    return null
  }
  const operator = String(field(input, 'operator') ?? '')
  const model = String(field(input, 'model') ?? '')
  if (DESTRUCTIVE_OPERATORS.has(operator)) {
    return operator === 'delete' && SINGLE_OBJECT_MODELS.test(model) ? 'other' : 'prod'
  }
  const writesMessage =
    operator.startsWith('create') || (/message/i.test(model) && operator.startsWith('update'))
  // People put into a new chat or its followers hear about it, like an invite.
  if (
    (/chat|message/i.test(model) && writesMessage) ||
    (operator.startsWith('create') && namesAudience(input))
  ) {
    return 'message'
  }
  return /task/i.test(model) && operator.startsWith('update') && namesTaskText(field(input, 'body'))
    ? 'message'
    : null
}

/** Operator edits put their destination in parameters, separate from the editable body. */
export function clickUpChatInput(
  service: string,
  operation: string,
  input: unknown
): Record<string, unknown> | null {
  if (!/clickup/i.test(service) || !input || typeof input !== 'object') {
    return null
  }
  if (/\bchat message\b/.test(operation)) {
    return Object.fromEntries(Object.entries(input))
  }
  if (
    operation !== 'execute operator' ||
    !/^(?:chat_)?message$/i.test(String(field(input, 'model'))) ||
    field(input, 'operator') !== 'update'
  ) {
    return null
  }
  const params = field(input, 'parameters')
  const message = field(params, 'message_id')
  return typeof message === 'string' && message.trim()
    ? {
        message_id: message,
        workspace_id: field(params, 'workspace_id') ?? field(input, 'workspace_id')
      }
    : null
}
