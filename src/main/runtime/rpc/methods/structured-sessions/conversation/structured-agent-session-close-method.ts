import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { OptionsParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import {
  requireStructuredCapability,
  requireStructuredCleanupHost
} from '../creation/structured-agent-session-gate'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { runsForBot } from '../../../../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { noteStructuredAgentSessionClose } from '../creation/structured-agent-session-close-before-create'
import {
  captureStructuredSessionSurface,
  retireCapturedStructuredSessionSurface
} from '../../../../agent-session/lifecycle/structured-agent-session-close'
import { sweepWorktreeAfterChatClose } from '../../../../../orca-plus/worktree-sweep/chat-close-worktree-sweep'

export const STRUCTURED_AGENT_SESSION_CLOSE_METHOD = defineLayoutWriteMethod({
  // Close only provider/in-memory state, preserving record/journal for future attachment.
  name: 'agentSession.close',
  permission: 'workspace',
  share: 'not-shared',
  params: OptionsParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    // A bot's thread or run keeps working when its tab closes; it waits in the bot's Activity.
    const keepRunning = runsForBot(ctx.runtime.bots, params.sessionId)
    // Record close before requiring host so even failed closes fence racing creates.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && !keepRunning) {
      noteStructuredAgentSessionClose(
        params.sessionId,
        (getStructuredAgentSessionHost()?.deps.store.getConversation(params.sessionId) ?? null) !==
          null
      )
    }
    const host = requireStructuredCleanupHost(ctx)
    // The caller's close: a teammate's in their own Home closes their tab only.
    if (
      !(
        await ctx.runtime.closeChatTabs({
          people: [callerTabPerson(ctx.callerScope)],
          sessionId: params.sessionId
        })
      ).hostList
    ) {
      if (!keepRunning) {
        await host.close(params.sessionId, 'user-close')
      }
      return { ok: true as const }
    }
    const surface = captureStructuredSessionSurface(host, params.sessionId, ctx.runtime)
    let tabRetired = false
    try {
      const result = await retireCapturedStructuredSessionSurface(
        host,
        params.sessionId,
        surface,
        ctx.runtime,
        keepRunning
      )
      if (result.error !== undefined) {
        throw result.error
      }
      tabRetired = result.committed
    } finally {
      if (!keepRunning) {
        await host.close(params.sessionId, 'user-close')
        // Custom build (worktree-sweep): the chat's worktree goes too once its work is merged — only after
        // this close retired the chat's tab; a failed or superseded retirement schedules nothing (Codex P2 24.11).
        // A launch-cancellation cleanup lands here too: that is the owner closing the tab while it launched.
        if (tabRetired) {
          sweepWorktreeAfterChatClose(params.sessionId, surface)
        }
      }
    }
    return { ok: true as const }
  }
})
