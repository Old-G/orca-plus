// Custom build (outgoing-approval-target): a Slack channel or member id as the owner knows it — `#name`,
// `DM with Name` — asked of the Orca+ bot, then of the owner's own Slack token (approve-slack-names: the
// bot is not in the owner's DMs or private channels). A name once found is kept on disk, so a slow or
// locked Slack after a restart still names the card. What neither can see stays unnamed here; the
// caller falls back to the ledger and the Slack scout.
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withSlackSession } from '../../slack/slack-client'
import { withSlackReader } from '../../slack/slack-reader'
import { SlackApiError, asSlackRecord, slackRequest } from '../../slack/slack-request'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { writeFileAtomically } from '../../filesystem/atomic-file-publication'
import { getLogsDirectory } from '../../observability/logs-directory'
import { createLocalFileSink, type LocalFileSink } from '../../observability/local-file-sink'
import { resolveObservabilityConsent } from '../../observability'
import { redactString } from '../../../shared/observability/redactor'
import { SLACK_READER_SCOPES } from '../../../shared/slack-app-manifest'

const SLACK_ID = /^[CGDUW][A-Z0-9]{6,}$/
const NAMES_FILE = 'approval-names.json'
let named: Map<string, string> | null = null
const warned = new Set<string>()
// Why: the card's short wait and the later slow one share one Slack request per id.
const inFlight = new Map<string, Promise<string | null>>()
// Why: a kept name is shown at once but asked again once per run, so a renamed channel catches up.
const refreshed = new Set<string>()

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function namesPath(): string {
  return join(getProfileUserDataPath(), 'slack', NAMES_FILE)
}

function knownNames(): Map<string, string> {
  if (named) {
    return named
  }
  named = new Map()
  try {
    const saved: unknown = JSON.parse(readFileSync(namesPath(), 'utf8'))
    for (const [id, name] of Object.entries(asSlackRecord(saved))) {
      if (SLACK_ID.test(id) && text(name)) {
        named.set(id, String(name).trim())
      }
    }
  } catch {
    // No file yet, or a broken one: names come from Slack again.
  }
  return named
}

function remember(id: string, name: string): void {
  const names = knownNames()
  if (names.get(id) === name) {
    return
  }
  names.set(id, name)
  try {
    mkdirSync(join(getProfileUserDataPath(), 'slack'), { recursive: true })
    // Why: a write cut short never loses the names kept before.
    writeFileAtomically(namesPath(), `${JSON.stringify(Object.fromEntries(names), null, 2)}\n`)
  } catch (error) {
    console.warn('[outgoing-approval] could not keep a Slack name:', error)
  }
}

async function personName(token: string, userId: string): Promise<string | null> {
  const user = asSlackRecord((await slackRequest(token, 'users.info', { user: userId })).user)
  const profile = asSlackRecord(user.profile)
  return (
    text(profile.real_name) ?? text(user.real_name) ?? text(profile.display_name) ?? text(user.name)
  )
}

async function lookUp(token: string, id: string): Promise<string | null> {
  if (id.startsWith('U') || id.startsWith('W')) {
    const name = await personName(token, id)
    return name ? `DM with ${name}` : null
  }
  const channel = asSlackRecord(
    (await slackRequest(token, 'conversations.info', { channel: id })).channel
  )
  if (channel.is_im === true) {
    const user = text(channel.user)
    const name = user ? await personName(token, user) : null
    return name ? `DM with ${name}` : null
  }
  if (channel.is_mpim === true) {
    return 'a group DM'
  }
  const name = text(channel.name)
  return name ? `#${name}` : null
}

let logSink: LocalFileSink | null = null

/** Main's console reaches no file in the installed app, so the reason also goes to the owner-only
 *  logs/outgoing-approval.ndjson, unless diagnostics are off. */
function logUnnamed(line: string): void {
  console.warn(line)
  try {
    if (!resolveObservabilityConsent().localFileEnabled) {
      return
    }
    logSink ??= createLocalFileSink({
      filePath: join(getLogsDirectory(), 'outgoing-approval.ndjson'),
      maxBytes: 256 * 1024,
      maxFiles: 2
    })
    logSink.push({ at: new Date().toISOString(), message: redactString(line) })
  } catch {
    // Why: a log that cannot be written must not cost the card its name lookup.
  }
}

/** The owner token's missing scope is fixed in the app's User Token Scopes, not by its manifest. */
function ownerFailure(error: unknown): string {
  const text = errorText(error)
  return error instanceof SlackApiError && error.code === 'missing_scope'
    ? `${text} (add ${SLACK_READER_SCOPES.join(', ')} under User Token Scopes, reinstall the app, paste the new xoxp- token in Settings → Slack)`
    : text
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The bot first, then the owner's token; null when neither names it. Each failure is logged once per
 *  id, so a card that shows a bare id can be traced to its cause. */
async function askSlack(id: string): Promise<string | null> {
  const reasons: string[] = []
  const byBot = await withSlackSession(({ tokens }) => lookUp(tokens.botToken, id)).catch(
    (error: unknown) => {
      reasons.push(`bot: ${errorText(error)}`)
      return null
    }
  )
  if (byBot) {
    return byBot
  }
  const byOwner = await withSlackReader((token) => lookUp(token, id)).catch((error: unknown) => {
    reasons.push(`owner token: ${ownerFailure(error)}`)
    return null
  })
  if (!byOwner && !warned.has(id)) {
    warned.add(id)
    logUnnamed(
      `[outgoing-approval] Slack could not name ${id}: ${reasons.join('; ') || 'no name in the answer'}`
    )
  }
  return byOwner
}

function lookupOnce(id: string): Promise<string | null> {
  const running = inFlight.get(id)
  if (running) {
    return running
  }
  const lookup = askSlack(id)
    .catch(() => null)
    .then((name) => {
      if (name) {
        refreshed.add(id)
        remember(id, name)
      }
      return name
    })
    .finally(() => inFlight.delete(id))
  inFlight.set(id, lookup)
  return lookup
}

/** Null when Slack is not connected, cannot see the conversation, or does not answer in time. */
export async function slackConversationName(id: string, timeoutMs = 2_500): Promise<string | null> {
  if (!SLACK_ID.test(id)) {
    return null
  }
  const known = knownNames().get(id)
  if (known) {
    if (!refreshed.has(id)) {
      refreshed.add(id)
      void lookupOnce(id)
    }
    return known
  }
  const timeout = new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([lookupOnce(id), timeout])
}
