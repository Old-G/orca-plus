import type { IntakeConnection } from '../../shared/hq-intake-event'
import { getStoredSlackMetadata } from './slack-credential-store'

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
