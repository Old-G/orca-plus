import type { HqIntake } from './hq-slack-intake'

/** Which messages a conversation's card stands for: an edit of their words keeps it, a new reply does not.
 *  Not its account or scope: a send writes those on the card. */
export function ledgerMessages(card: HqIntake): string {
  return JSON.stringify([
    'ledger-messages',
    card.channel,
    card.conversationId,
    card.ts,
    card.lastTs ?? card.ts,
    card.threadTs,
    card.more
  ])
}

// Only the source content, never the pending badge, route suggestion or owner action.
export function ledgerVersion(card: HqIntake): string {
  return JSON.stringify([
    'ledger-version',
    card.channel,
    card.conversationId,
    card.ts,
    card.lastTs ?? card.ts,
    card.threadTs,
    card.more,
    card.authorSlackId,
    card.author,
    card.text,
    card.permalink,
    card.links,
    card.files,
    card.sourceAccount,
    card.sourceScope
  ])
}
