// Custom build (chat-auto-effort): the setting and the rules, bound at startup.
import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import { effortByRules } from './effort-by-rules'
import { createChatRoleOf } from './lead-plan-registry'
import { provideNativeChatAutoEffort, recentAutoEffortOutcomes } from './native-chat-auto-effort'
import type { ChatAutoEffortStatus } from '../../../shared/chat-auto-effort-status'

export function registerNativeChatAutoEffort(
  store: Store,
  startedByChat: (sessionId: string) => boolean
): void {
  provideNativeChatAutoEffort({
    enabled: () => store.getSettings().nativeChatAutoEffort === true,
    pick: async (input) => effortByRules(input),
    roleOf: createChatRoleOf({ hqPath: () => store.getSettings().hqPath }),
    startedByChat
  })
  // Why the old name: the channel is what Settings asks for the recent picks.
  ipcMain.handle('hqProjects:autoEffortKeyStatus', (): ChatAutoEffortStatus => ({
    recent: recentAutoEffortOutcomes()
  }))
}
