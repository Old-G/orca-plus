// Custom build (outgoing-approval-target): a Slack channel or member id as the owner knows it — `#name`,
// `DM with Name` — asked of the Orca+ bot, then of the owner's own Slack token (approve-slack-names: the
// bot is not in the owner's DMs or private channels). A name once found is kept on disk, so a slow or
// locked Slack after a restart still names the card. What neither can see stays unnamed here; the
// caller falls back to the ledger and the Slack scout.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withSlackSession } from '../../slack/slack-client'
import { withSlackReader } from '../../slack/slack-reader'
import { asSlackRecord, slackRequest } from '../../slack/slack-request'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

const SLACK_ID = /^[CGDUW][A-Z0-9]{6,}$/
const NAMES_FILE = 'approval-names.json'
let named: Map<string, string> | null = null
const warned = new Set<string>()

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
    writeFileSync(namesPath(), `${JSON.stringify(Object.fromEntries(names), null, 2)}\n`)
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
    reasons.push(`owner token: ${errorText(error)}`)
    return null
  })
  if (!byOwner && !warned.has(id)) {
    warned.add(id)
    console.warn(
      `[outgoing-approval] Slack could not name ${id}:`,
      reasons.join('; ') || 'no name in the answer'
    )
  }
  return byOwner
}

/** Null when Slack is not connected, cannot see the conversation, or does not answer in time. */
export async function slackConversationName(id: string, timeoutMs = 2_500): Promise<string | null> {
  if (!SLACK_ID.test(id)) {
    return null
  }
  const known = knownNames().get(id)
  if (known) {
    return known
  }
  const lookup = askSlack(id).catch(() => null)
  const timeout = new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    timer.unref?.()
  })
  // Why: a lookup that outlives the card's wait still keeps its name for the next card.
  void lookup.then((name) => (name ? remember(id, name) : undefined))
  return Promise.race([lookup, timeout])
}
