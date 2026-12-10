// Custom build (hq-lead-always-shown, owner 10.12): the recorded roles of the open chats, so HQ's chat
// list for the phone keeps a lead launched with `--role` on view whatever its title says.
import { ipcMain } from 'electron'
import type { HqChatRole } from '../../shared/hq-chat-role'

const MAX_SESSIONS = 5000

/** The role of each of `sessionIds` that has one; a non-array asks for nothing. */
export function hqChatRolesOf(
  roleOf: (sessionId: string) => HqChatRole | null,
  sessionIds: unknown
): Record<string, HqChatRole> {
  const roles: Record<string, HqChatRole> = {}
  if (!Array.isArray(sessionIds)) {
    return roles
  }
  for (const sessionId of sessionIds.slice(0, MAX_SESSIONS)) {
    if (typeof sessionId !== 'string') {
      continue
    }
    try {
      const role = roleOf(sessionId)
      if (role) {
        roles[sessionId] = role
      }
    } catch {
      // Why: a role the pulse store cannot read leaves the chat to its name, as before.
    }
  }
  return roles
}

export function registerHqChatRolesIpc(
  pulse: () => { roleOf: (sessionId: string) => HqChatRole | null }
): void {
  ipcMain.handle('hqProjects:chatRoles', (_event, sessionIds: unknown) =>
    hqChatRolesOf((sessionId) => pulse().roleOf(sessionId), sessionIds)
  )
}
