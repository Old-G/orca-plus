// Custom build (hq): the settings a paired client reads, with the desktop's defaults filled in.
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { HqClientSettings } from '../../shared/hq-client-settings'

export function hqClientSettingsOf(current: GlobalSettings): HqClientSettings {
  return {
    hqPath: current.hqPath ?? null,
    hqProjectClickUpLists: current.hqProjectClickUpLists ?? {},
    hqDeferredAfterMinutes: current.hqDeferredAfterMinutes,
    hqDeferredDismissed: current.hqDeferredDismissed ?? {},
    hqTriageDecisions: current.hqTriageDecisions ?? {},
    hqChatsView: current.hqChatsView,
    hqKeptProjectIds: current.hqKeptProjectIds ?? [],
    hqMarkedChatKeys: current.hqMarkedChatKeys ?? [],
    hqVoicePromptsEnabled: current.hqVoicePromptsEnabled === true,
    hqPinnedSeenAt: current.hqPinnedSeenAt ?? {},
    hqPlusPalette: current.hqPlusPalette,
    hqPlusDecor: current.hqPlusDecor
  }
}
