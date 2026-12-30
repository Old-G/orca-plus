// Custom build (outgoing-approval): which MCP tool calls message a person or delete something for good.
// Every other write passes (owner's call, 02.10.2026).
import type { PulseDraftKind } from '../pulse-types'
import {
  MAX_OUTGOING_BODY_LENGTH,
  type OutgoingAction,
  type OutgoingHoldClass
} from './outgoing-action'
import { deleteHold, movesMoney, worstHold } from './outgoing-hold-class'
import { clickUpChatInput, clickUpOperatorHold } from './outgoing-clickup-operator-rules'
import { clickUpCommentToAPerson, rewritesClickUpTaskText } from './outgoing-clickup-text-rules'
import { isQuietAct, namesAudience } from './outgoing-mcp-audience'
import { writesSql } from './outgoing-remote-write'

// Why: local or private-only servers — the IDE bridge, browser automation (not covered in v1)
// and Claude Docs, which stay private until shared.
const EXEMPT_SERVERS = [
  /^ide$/,
  /^claude-in-chrome$/,
  /^plugin_playwright_/,
  /^claude_ai_Claude_Docs$/
]

// Why: matched as whole name tokens, so `get_task_comments` or `download_task_attachment` stay reads.
const MESSAGE_TOKENS = new Set([
  'send',
  'reply',
  'respond',
  'forward',
  'schedule',
  'notify',
  'invite',
  'share',
  'hand'
])

const DELETE_TOKENS = new Set([
  'delete',
  'destroy',
  'purge',
  'wipe',
  'erase',
  'drop',
  'truncate',
  'terminate'
])

// Why by name: a search takes a `query` too, in plain words.
const SQL_TOKENS = new Set(['sql', 'query', 'execute', 'statement', 'migration', 'database', 'db'])
// Where a query tool keeps its SQL, and where a gateway keeps what it hands to the tool it names.
const SQL_KEYS = ['sql', 'query', 'statement']
const GIVEN_KEYS = ['arguments', 'args', 'input', 'params', 'parameters']

// Why: a leading read verb wins over later tokens — `getTicketComment`, `get_file_upload_url` are reads.
const READ_LEADS = new Set([
  'check',
  'count',
  'describe',
  'download',
  'fetch',
  'filter',
  'find',
  'get',
  'list',
  'lookup',
  'preview',
  'query',
  'read',
  'resolve',
  'search',
  'show',
  'suggest',
  'view'
])

const BODY_KEYS = [
  // First: the words sent with a file; its `title` is only the file's name.
  'initial_comment',
  'message',
  'text',
  'comment_text',
  'comment',
  'content',
  'body',
  'markdown_description',
  'markdown_content',
  'description',
  'html_content',
  'reply',
  'name',
  'title'
]

const TARGET_KEYS = [
  'channel_id',
  'channel',
  'user_id',
  'user_ids',
  'users',
  'to',
  'recipient',
  'email',
  'task_id',
  'entity_id',
  'list_id',
  'ticket_id',
  'ticketId',
  'thread_id',
  'event_id',
  'id'
]

export type McpToolName = { server: string; tool: string }

export function parseMcpToolName(name: string): McpToolName | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  return match ? { server: match[1], tool: match[2] } : null
}

export function mcpToolTokens(tool: string): string[] {
  return tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

export function classifyMcpCall(name: McpToolName, input: unknown): OutgoingAction | null {
  if (EXEMPT_SERVERS.some((pattern) => pattern.test(name.server))) {
    return null
  }
  const tokens = mcpToolTokens(name.tool)
  if (tokens.includes('authenticate') || tokens.includes('authentication')) {
    return null
  }
  const service = name.server.replace(/^claude_ai_/, '').replace(/_+/g, ' ')
  const verbs = tokens.length > 1 && isServiceToken(tokens[0], service) ? tokens.slice(1) : tokens
  const writesDatabase =
    verbs.some((token) => SQL_TOKENS.has(token)) &&
    SQL_KEYS.some((key) => writesSql(String(readField(input, key) ?? '')))
  if (READ_LEADS.has(verbs[0]) && !(verbs[0] === 'query' && writesDatabase)) {
    return null
  }
  // Review 22.12: a gateway is judged as the tools it names; the worst of all names the card.
  const inner = innerCalls(name, input)
  const calls = [
    classifyOwnCall(name, input, service, tokens, verbs, writesDatabase, inner.length > 0),
    ...inner.map((call) => {
      const action = classifyMcpCall(call.name, call.input)
      // Why no field: the card can edit only what the outer call holds itself.
      return action && { ...action, editField: null }
    })
  ].filter((action) => action !== null)
  const worst = worstHold(calls.map((action) => action.hold ?? 'prod'))
  return calls.find((action) => (action.hold ?? 'prod') === worst) ?? null
}

/** The tools an input names, at any depth, each with what it is given. */
function innerCalls(
  outer: McpToolName,
  input: unknown
): { name: McpToolName; input: Record<string, unknown> }[] {
  if (!input || typeof input !== 'object') {
    return []
  }
  const { tool, tool_name: snake, toolName, ...rest } = input as Record<string, unknown>
  const givesInput = GIVEN_KEYS.some((key) => rest[key] && typeof rest[key] === 'object')
  const inner = tool ?? snake ?? toolName ?? (givesInput ? rest.name : undefined)
  if (typeof inner !== 'string') {
    return Object.values(input).flatMap((value) => innerCalls(outer, value))
  }
  const server = rest.server ?? rest.source
  const given = GIVEN_KEYS.map((key) => rest[key]).find(
    (value) => value && typeof value === 'object'
  )
  return [
    {
      name: parseMcpToolName(inner) ?? {
        server: typeof server === 'string' ? server : outer.server,
        tool: inner
      },
      input: (given as Record<string, unknown> | undefined) ?? rest
    }
  ]
}

function classifyOwnCall(
  name: McpToolName,
  input: unknown,
  service: string,
  tokens: string[],
  verbs: string[],
  writesDatabase: boolean,
  handsOver: boolean
): OutgoingAction | null {
  const holds: OutgoingHoldClass[] = writesDatabase ? ['prod'] : []
  if (verbs.some((token) => DELETE_TOKENS.has(token))) {
    holds.push(deleteHold(verbs))
  }
  if (
    messagesAPerson(name, verbs) ||
    // Why not a gateway's own: the fields belong to the tool it names. The operator tool has its own rules.
    (!handsOver &&
      name.tool !== 'clickup_execute_operator' &&
      !verbs.includes('draft') &&
      !isQuietAct(verbs) &&
      namesAudience(input)) ||
    rewritesClickUpTaskText(name.server, name.tool, input) ||
    clickUpCommentToAPerson(name.server, name.tool, input)
  ) {
    holds.push('message')
  }
  // Owner 22.12: money keeps its card.
  if (movesMoney(verbs)) {
    holds.push('prod')
  }
  const operatorHold = clickUpOperatorHold(name.server, name.tool, input)
  if (operatorHold) {
    holds.push(operatorHold)
  }
  if (holds.length === 0) {
    return null
  }
  const operation = verbs.join(' ')
  const chat = clickUpChatInput(service, operation, input)
  const bodyKey = BODY_KEYS.find((key) => typeof readField(input, key) === 'string')
  const body = bodyKey ? String(readField(input, bodyKey)) : compactJson(input)
  return {
    service,
    operation,
    draftKind: draftKindFor(service, tokens),
    hold: worstHold(holds),
    target: chat
      ? readTarget(chat, ['parent_message_id', 'message_id', ...TARGET_KEYS])
      : readTarget(input),
    body: body.slice(0, MAX_OUTGOING_BODY_LENGTH),
    editField: bodyKey ?? null
  }
}

/** The name alone says it writes to a person; a draft is not sent. */
function messagesAPerson({ server, tool }: McpToolName, verbs: string[]): boolean {
  if (verbs.includes('draft') && !/^send,draft\b/.test(verbs.join())) {
    return false
  }
  if (
    verbs.some((token) => MESSAGE_TOKENS.has(token)) ||
    // Why with its object: `slack_post_message` writes to people, `post_invoice` does not.
    (verbs.includes('post') && verbs.some((token) => /^(?:message|dm|chat|thread)$/.test(token))) ||
    (verbs.includes('request') && verbs.includes('access'))
  ) {
    return true
  }
  return (
    (/clickup/i.test(server) && verbs.includes('update') && isChatMessage(verbs)) ||
    // Why by the server: a comment on a Slack list goes to its followers, and no field names them.
    (/slack/i.test(`${server} ${tool}`) && verbs.includes('comment') && !isQuietAct(verbs))
  )
}

function isChatMessage(verbs: string[]): boolean {
  return verbs.includes('chat') && verbs.includes('message')
}

// Why by name too: a second account's server is named by the owner, its tools still start with the service.
const SERVICES = new Set(['slack', 'clickup', 'gmail', 'zoho', 'telegram', 'gitlab', 'github'])

function isServiceToken(token: string, service: string): boolean {
  return SERVICES.has(token) || service.toLowerCase().replace(/\s+/g, '').startsWith(token)
}

function draftKindFor(service: string, tokens: string[]): PulseDraftKind {
  const clickUp = /clickup/i.test(service)
  if (clickUp && tokens.includes('comment')) {
    return 'clickup-comment'
  }
  if (clickUp && tokens.includes('create') && tokens.includes('task')) {
    return 'clickup-task'
  }
  if (clickUp && tokens.includes('update') && isChatMessage(tokens)) {
    return 'message'
  }
  if (['send', 'reply', 'forward', 'schedule'].some((token) => tokens.includes(token))) {
    return 'message'
  }
  return 'other'
}

function readField(input: unknown, key: string): unknown {
  return input && typeof input === 'object' ? Reflect.get(input, key) : undefined
}

function readTarget(input: unknown, keys = TARGET_KEYS): string | null {
  for (const key of keys) {
    const value = readField(input, key)
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
    if (Array.isArray(value) && value.length > 0) {
      return value.map((entry) => String(entry)).join(', ')
    }
  }
  return null
}

function compactJson(input: unknown): string {
  try {
    return JSON.stringify(input ?? {}, null, 2)
  } catch {
    return ''
  }
}
