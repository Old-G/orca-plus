// Mechanical hides ledger conversations and tries to forward matched replies. Both modes can
// call models for routing or work classification. See docs/reference/hq-routing.md.
export type HqFeedMode = 'mechanical' | 'full'

export function hqFeedMode(settings: { hqFeedMode?: HqFeedMode } | null | undefined): HqFeedMode {
  return settings?.hqFeedMode ?? 'mechanical'
}

export function hqFeedMechanical(
  settings: { hqFeedMode?: HqFeedMode } | null | undefined
): boolean {
  return hqFeedMode(settings) === 'mechanical'
}

/** Full mode allows ledger readers in both shadow and on. */
export function hqLedgerReads(
  settings: { hqLedger?: 'off' | 'shadow' | 'on'; hqFeedMode?: HqFeedMode } | null | undefined
): boolean {
  return settings?.hqLedger !== 'off' && !hqFeedMechanical(settings)
}

/** Full mode allows ClickUp triage and mail intake when the chats view is enabled. */
export function hqCardReadersRun(
  settings: { hqChatsView?: boolean; hqFeedMode?: HqFeedMode } | null | undefined
): boolean {
  return settings?.hqChatsView !== false && !hqFeedMechanical(settings)
}
