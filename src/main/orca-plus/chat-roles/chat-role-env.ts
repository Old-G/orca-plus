// Custom build (hq-chat-roles, owner 14.11): a native chat's process sees the role it was launched with
// as ORCA_CHAT_ROLE, on every start of it, a resume after a restart included — hooks read the role
// instead of guessing it from the prompt.
import { ORCA_CHAT_ROLE_ENV, type HqChatRole } from '../../../shared/hq-chat-role'

let readRole: ((sessionId: string) => HqChatRole | null) | null = null

// Custom build (hq-intake-light): the same host's record of chats that start light.
let readIntake: ((sessionId: string) => boolean) | null = null

export function bindIntakeChatLookup(read: ((sessionId: string) => boolean) | null): void {
  readIntake = read
}

/** False when it cannot be read: the chat then starts with everything. */
export function isIntakeChat(sessionId: string): boolean {
  try {
    return readIntake?.(sessionId) ?? false
  } catch (error) {
    console.warn('[hq-intake-light] the mark could not be read; the chat starts full', error)
    return false
  }
}

export function bindChatRoleLookup(read: ((sessionId: string) => HqChatRole | null) | null): void {
  readRole = read
}

/** Binds the lookup to this host's own record of the chats. Called from the host-common startup, so a
 *  headless orcad (which never registers HQ's journal) hands a remote `agent.launch --role` its role. */
export function bindChatRoleLookupToRuntime(runtime: {
  pulseChats: () => {
    roleOf: (sessionId: string) => HqChatRole | null
    isIntake: (sessionId: string) => boolean
  }
}): void {
  bindChatRoleLookup((sessionId) => runtime.pulseChats().roleOf(sessionId))
  bindIntakeChatLookup((sessionId) => runtime.pulseChats().isIntake(sessionId))
}

/** Custom build (chat-auto-effort-roles): the role the chat was launched with, for its effort. */
export function chatRoleOfSession(sessionId: string): HqChatRole | null {
  try {
    return readRole?.(sessionId) ?? null
  } catch (error) {
    console.warn('[chat-roles] the chat role could not be read', error)
    return null
  }
}

/** Custom build (lead-summary-pin): a lead's chat, whose cards keep its last summary. */
export function isLeadSession(sessionId: string): boolean {
  const role = chatRoleOfSession(sessionId)
  return role === 'lead' || role === 'sublead'
}

export function chatRoleChildEnv(sessionId: string): Record<string, string> {
  try {
    const role = readRole?.(sessionId) ?? null
    return role ? { [ORCA_CHAT_ROLE_ENV]: role } : {}
  } catch {
    // Why: the chat starts without its role rather than not at all.
    return {}
  }
}
