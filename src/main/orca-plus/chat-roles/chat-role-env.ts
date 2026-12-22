// Custom build (hq-chat-roles, owner 14.11): a native chat's process sees the role it was launched with
// as ORCA_CHAT_ROLE, on every start of it, a resume after a restart included — hooks read the role
// instead of guessing it from the prompt.
import { ORCA_CHAT_ROLE_ENV, type HqChatRole } from '../../../shared/hq-chat-role'
import type { LeadSession } from '../../../shared/agent-session/requests/lead-summary-pin'

type OwnerNamesStore = {
  getSettings: () => { notifications?: { ownerNames?: readonly string[] } }
}

let readRole: ((sessionId: string) => HqChatRole | null) | null = null
let readOwnerNames: (() => readonly string[]) | null = null

export function bindChatRoleLookup(read: ((sessionId: string) => HqChatRole | null) | null): void {
  readRole = read
}

/** Binds the lookup to this host's own record of the chats. Called from the host-common startup, so a
 *  headless orcad (which never registers HQ's journal) hands a remote `agent.launch --role` its role. */
export function bindChatRoleLookupToRuntime(
  runtime: { pulseChats: () => { roleOf: (sessionId: string) => HqChatRole | null } },
  store?: OwnerNamesStore
): void {
  readOwnerNames = store ? () => store.getSettings().notifications?.ownerNames ?? [] : null
  bindChatRoleLookup((sessionId) => runtime.pulseChats().roleOf(sessionId))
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

/** Custom build (lead-summary-pin): set for a lead's chat, whose cards keep its last summary. */
export function leadSessionOf(sessionId: string): LeadSession | undefined {
  const role = chatRoleOfSession(sessionId)
  return role === 'lead' || role === 'sublead'
    ? { ownerNames: [...(readOwnerNames?.() ?? [])] }
    : undefined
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
