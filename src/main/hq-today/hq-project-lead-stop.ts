import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Why that lead takes nothing: the owner's own mode is a rule, a lease in flight is not. */
export function projectLeadStop(sessionId: string): 'lead-permission' | 'lead-not-ready' {
  try {
    const mode = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.permissionMode
    return mode && mode !== 'auto' ? 'lead-permission' : 'lead-not-ready'
  } catch {
    return 'lead-not-ready'
  }
}
