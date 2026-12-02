// Custom build (hq-feed-mechanical, owner 02.12): HQ's feed without model readers. Mechanical (the
// default) stops the readers that call a model — the Slack/Gmail/ClickUp ledger, drafts, promises,
// ClickUp triage and request cards, mail intake, the MR watch's judge, in-work, the router sweep —
// hides the cards they left, and passes a person's answer straight to the chat that asked.
// Full brings all of it back.
export type HqFeedMode = 'mechanical' | 'full'

export function hqFeedMode(settings: { hqFeedMode?: HqFeedMode } | null | undefined): HqFeedMode {
  return settings?.hqFeedMode ?? 'mechanical'
}

export function hqFeedMechanical(
  settings: { hqFeedMode?: HqFeedMode } | null | undefined
): boolean {
  return hqFeedMode(settings) === 'mechanical'
}

/** The ledger's model readers run: the ledger is not off and the feed is not mechanical. */
export function hqLedgerReads(
  settings: { hqLedger?: 'off' | 'shadow' | 'on'; hqFeedMode?: HqFeedMode } | null | undefined
): boolean {
  return settings?.hqLedger !== 'off' && !hqFeedMechanical(settings)
}

/** HQ's model card makers (ClickUp triage and requests, mail intake, the router sweep) run: the chats
 *  view is on and the feed is not mechanical. */
export function hqCardReadersRun(
  settings: { hqChatsView?: boolean; hqFeedMode?: HqFeedMode } | null | undefined
): boolean {
  return settings?.hqChatsView !== false && !hqFeedMechanical(settings)
}
