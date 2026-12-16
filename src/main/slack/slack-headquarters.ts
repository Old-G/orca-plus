// Custom build (headquarters): reuse the installed bot, never the owner's reader credentials.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { IntakeConnection } from '../../shared/hq-intake-event'
import { getStoredSlackMetadata, loadStoredSlackTokens } from './slack-credential-store'
import { slackRequest, SlackApiError } from './slack-request'
import { isSlackPausedForThisInstance } from './slack-instance-gate'

export function slackIdentity(): IntakeConnection | null {
  const meta = getStoredSlackMetadata()
  return meta
    ? {
        provider: 'slack',
        tenant: meta.teamId,
        account: JSON.stringify([meta.bot.id, meta.owner.id]),
        self: [meta.bot.id, meta.owner.id]
      }
    : null
}

export async function slackWorkCommand(runtime: OrcaRuntimeService, raw: unknown) {
  const identity = slackIdentity()
  if (!identity || isSlackPausedForThisInstance()) {
    return 'unavailable'
  }
  const queue = runtime.pulseIntake()
  const claim = await queue.command(identity, raw)
  if (typeof claim === 'boolean') {
    return claim ? 'saved' : 'conflict'
  }
  let confirmed = false
  try {
    const fresh = slackIdentity()
    const tokens = loadStoredSlackTokens()
    if (tokens && fresh?.account === identity.account && fresh.tenant === identity.tenant) {
      await slackRequest(tokens.botToken, 'reactions.add', {
        channel: claim.channel,
        timestamp: claim.timestamp,
        name: 'eyes'
      })
      confirmed = true
    }
  } catch (error) {
    confirmed = error instanceof SlackApiError && error.code === 'already_reacted'
  }
  queue.finish(claim.fingerprint, confirmed ? 'confirmed' : 'uncertain')
  return confirmed ? 'confirmed' : 'uncertain'
}
