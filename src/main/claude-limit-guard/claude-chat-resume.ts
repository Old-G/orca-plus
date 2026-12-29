// Custom build (claude-limit-guard): sends a stopped native chat its continue prompt, on the account
// launches use now.
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { readStructuredSessionGateFacts } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { sendAgentTurn } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mainProcessState } from '../startup/main-process-state'
import { CLAUDE_LIMIT_CONTINUE_PROMPT } from '../../shared/claude-limit-guard'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { moveClaudeChatToRoutedAccount } from './claude-chat-account-follow'
import { claudeChatLaunchHome } from './claude-chat-launch-homes'

export async function resumeNativeChat(
  sessionId: string,
  prompt: string = CLAUDE_LIMIT_CONTINUE_PROMPT
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const fence = host?.deps.store.getRecord(sessionId)?.lease.runtimeFence
  const gate = await readStructuredSessionGateFacts(sessionId)
  // Why: a running turn means someone already resumed it; an unattached session cannot take input.
  if (!host || !fence || !gate || gate.turnRunning) {
    return false
  }
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: prompt }]
  }
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId,
    callerKey: `trusted-local:claude-limit-guard:${sessionId}`,
    turn: {
      body,
      operationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: fence,
      delivery: 'now'
    }
  })
  return outcome.kind !== 'refused'
}

export async function hasClaudeTranscript(input: {
  providerSessionId: string
  claudeProjectsDir: string
}): Promise<boolean> {
  return (
    (await resolveSessionFilePath('claude', input.providerSessionId, {
      claudeProjectsDir: input.claudeProjectsDir
    })) !== null
  )
}

export async function routedClaudeConfigDir(): Promise<string | null> {
  return (
    (await mainProcessState.core.claudeRuntimeAuth?.prepareForClaudeLaunch())?.configDir ?? null
  )
}

export async function nativeChatOnOtherAccount(sessionId: string): Promise<boolean> {
  const live = claudeChatLaunchHome(sessionId)
  const routed = live === undefined ? null : await routedClaudeConfigDir()
  return routed !== null && live !== routed
}

/** Moves the chat to the account launches run in now, then sends the continue prompt. */
export async function resumeNativeChatOnRoutedAccount(
  sessionId: string,
  prompt?: string
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (host) {
    await moveClaudeChatToRoutedAccount(
      {
        getRecord: (id) => host.deps.store.getRecord(id),
        routedConfigDir: routedClaudeConfigDir,
        launchHome: claudeChatLaunchHome,
        switchAccountHome: host.lifetime.switchAccountHome,
        hasTranscript: hasClaudeTranscript,
        log: (message) => console.log('[claude-limit-guard]', message)
      },
      sessionId
    )
  }
  return resumeNativeChat(sessionId, prompt)
}

export function nativeChatWorktreeId(sessionId: string): string | null {
  const tabs = getStructuredAgentSessionHost()?.listSessionTabs() ?? []
  return tabs.find((tab) => tab.sessionId === sessionId)?.workspaceId ?? null
}
