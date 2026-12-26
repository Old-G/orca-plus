import { AsyncLocalStorage } from 'node:async_hooks'
import { ensureElectronProxyFromEnvironment } from '../network/proxy-settings'
import { getMainHttpClient } from '../network/http-client'
import { withSpan } from '../observability/tracer'

const SLACK_API_BASE_URL = 'https://slack.com/api'
const REQUEST_TIMEOUT_MS = 30_000
const MAX_CONCURRENT = 4
// Why: Slack's per-method tier limits answer 429 with Retry-After; one bounded wait covers a burst.
const MAX_RETRY_AFTER_MS = 30_000

// Why: these mean the saved token itself is unusable, not that one call was refused.
const AUTH_ERRORS = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked'])

export class SlackApiError extends Error {
  code: string

  constructor(code: string, message?: string) {
    super(message ?? describeSlackError(code))
    this.name = 'SlackApiError'
    this.code = code
  }
}

export function isSlackAuthError(error: unknown): boolean {
  return error instanceof SlackApiError && AUTH_ERRORS.has(error.code)
}

/** The code of a request not sent because its token was disconnected in Orca+. */
export const SLACK_TOKEN_DROPPED = 'token_dropped'
// Why here: a disconnect does not revoke the token, and a read under way holds it through its next page,
// its thread reads and its waits; every one of them is sent below.
const droppedTokens = new Set<string>()
// Why beside the set: the same token may be connected again while work of the disconnected one still runs;
// each connection has its own end, and only what started on the current one goes on.
const connectionEnds = new Map<string, AbortController>()

type SlackConnection = { token: string; dropped: AbortSignal; validating: boolean }
const heldConnection = new AsyncLocalStorage<SlackConnection>()

function connectionNow(token: string, validating = false): SlackConnection {
  const end = connectionEnds.get(token) ?? new AbortController()
  connectionEnds.set(token, end)
  return { token, dropped: end.signal, validating }
}

/** Runs `run` on the token's connection as it is now: once that is dropped, no request `run` makes later is
 *  sent, a reconnect with the same token included. */
export function onSlackConnection<T>(token: string, run: () => Promise<T>): Promise<T> {
  return heldConnection.run(connectionNow(token), run)
}

/** Does private work on the token's connection as it is now. Once that is dropped `work` is told to stop, and
 *  what it still returns or fails with is thrown away: `keep` gets a result only on a live connection. */
export function keepOnSlackConnection<T>(
  token: string,
  work: (dropped: AbortSignal) => Promise<T>,
  keep: (result: T) => void
): Promise<void> {
  const connection = connectionNow(token)
  return heldConnection.run(connection, async () => {
    assertConnected(connection)
    let result: T
    try {
      result = await work(connection.dropped)
    } catch (error) {
      assertConnected(connection)
      throw error
    }
    // Why nothing is awaited between the two: a drop in the gap would keep what it must throw away.
    assertConnected(connection)
    keep(result)
  })
}

/** Runs the checks of a token being connected; until `restoreSlackToken` nobody else may use a dropped one. */
export function validatingSlackToken<T>(token: string, run: () => Promise<T>): Promise<T> {
  return heldConnection.run(connectionNow(token, true), run)
}

export function dropSlackToken(token: string): void {
  droppedTokens.add(token)
  connectionEnds.get(token)?.abort(new SlackApiError(SLACK_TOKEN_DROPPED))
  connectionEnds.delete(token)
}

/** Lets new requests use the token again; those of the dropped connection stay refused. */
export function restoreSlackToken(token: string): void {
  droppedTokens.delete(token)
}

function assertConnected({ token, dropped, validating }: SlackConnection): void {
  if (dropped.aborted || (droppedTokens.has(token) && !validating)) {
    throw new SlackApiError(SLACK_TOKEN_DROPPED)
  }
}

export function describeSlackError(code: string): string {
  switch (code) {
    case 'invalid_auth':
    case 'not_authed':
    case 'token_revoked':
    case 'account_inactive':
      return 'Slack rejected the token. Reconnect Slack with a valid token.'
    case 'missing_scope':
      return 'The Slack app is missing a permission. Recreate it from the Orca+ manifest and reinstall.'
    case 'user_not_found':
      return 'Slack has no user with that member ID in this workspace.'
    case 'channel_not_found':
      return 'Slack could not find that channel, or the bot is not a member of it.'
    case 'not_in_channel':
      return 'Invite the Orca+ bot to that channel first (/invite @orca-plus).'
    case 'not_allowed_token_type':
      return 'That token has the wrong type: the bot token starts with xoxb-, the app token with xapp-.'
    case SLACK_TOKEN_DROPPED:
      return 'Slack was disconnected.'
    case 'ratelimited':
      return 'Slack rate limit reached. Try again in a minute.'
    default:
      return `Slack request failed: ${code}`
  }
}

export function asSlackRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

let running = 0
const waiting: (() => void)[] = []

async function acquireSlot(): Promise<void> {
  if (running < MAX_CONCURRENT) {
    running += 1
    return
  }
  await new Promise<void>((resolve) => waiting.push(resolve))
  running += 1
}

function releaseSlot(): void {
  running -= 1
  waiting.shift()?.()
}

// Why form encoding: every Web API method accepts it, while several read methods ignore JSON bodies.
function encodeSlackArgs(args: Record<string, unknown>): URLSearchParams {
  const body = new URLSearchParams()
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) {
      continue
    }
    body.set(key, typeof value === 'string' ? value : JSON.stringify(value))
  }
  return body
}

async function sendOnce(
  url: string,
  connection: SlackConnection,
  args: Record<string, unknown>
): Promise<Response> {
  const httpClient = getMainHttpClient()
  const proxySession = httpClient.proxySession()
  await ensureElectronProxyFromEnvironment({
    ...(proxySession ? { proxySession } : {}),
    probeUrl: url
  }).catch(() => undefined)
  assertConnected(connection)
  return httpClient.fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${connection.token}`,
      'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8'
    },
    body: encodeSlackArgs(args).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'))
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : 1000
}

/** Calls one Web API method; resolves to the body when Slack answers `ok: true`. */
export async function slackRequest(
  token: string,
  method: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const url = `${SLACK_API_BASE_URL}/${method}`
  const held = heldConnection.getStore()
  const connection = held?.token === token ? held : connectionNow(token)
  await acquireSlot()
  try {
    return await withSpan(
      'slack.request',
      async () => {
        let response = await sendOnce(url, connection, args)
        if (response.status === 429) {
          await new Promise((resolve) => setTimeout(resolve, retryAfterMs(response)))
          response = await sendOnce(url, connection, args)
        }
        if (response.status === 429) {
          throw new SlackApiError('ratelimited')
        }
        if (!response.ok) {
          throw new SlackApiError(`http_${response.status}`)
        }
        const body = asSlackRecord(await response.json())
        if (body.ok !== true) {
          throw new SlackApiError(typeof body.error === 'string' ? body.error : 'unknown_error')
        }
        return body
      },
      { kind: 'client' }
    )
  } finally {
    releaseSlot()
  }
}
