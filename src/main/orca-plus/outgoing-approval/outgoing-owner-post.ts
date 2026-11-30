// Custom build (slack-owner-post, owner 30.11): on Approve Orca+ posts the agent's Slack message itself,
// as the owner, with the footer small and grey under the text; Slack adds no «Sent using @Claude». The
// agent's call does not run: it hears the result instead, and the message goes into the ledger and the
// router's bindings as its finished call would have put it. No token, a missing scope or any refusal
// leaves the agent's own call to send it, footer in the text, as before.
import { withOutgoingFooter } from '../../../shared/outgoing-approval/outgoing-footer'
import {
  slackOwnerPostPlan,
  slackOwnerPostReply,
  slackOwnerPostResult
} from '../../../shared/outgoing-approval/outgoing-slack-owner-post'
import type { PulseDraft } from '../../../shared/pulse-types'
import { logHqRouterSlackOwner } from '../../hq-today/hq-router-log'
import { slackOwnerSend } from '../../slack/slack-owner-actions'
import type { OutgoingSentReport } from './outgoing-gate-http'

export type OwnerPostDeps = {
  /** Records the post as the agent's finished call — the ledger row and the thread's binding. */
  record: (report: OutgoingSentReport) => Promise<void>
  send?: typeof slackOwnerSend
  log?: typeof logHqRouterSlackOwner
}

const SENT_NO_PLACE =
  'Sent. The user approved this Slack message in the Orca+ bell, and Orca+ posted it in Slack as the user itself, so this tool call did not run. This is not an error: do not send the message again. Slack did not say where it landed.'

/** What the agent hears in place of its call; null when its own call should send the message. */
export async function postApprovedAsOwner(
  decided: PulseDraft,
  release: { footer: string | null; threadTs: string | null },
  deps: OwnerPostDeps
): Promise<string | null> {
  const call = decided.call
  const plan = slackOwnerPostPlan(call, decided.body, release.footer, release.threadTs)
  if (!call || !plan) {
    return null
  }
  const { result, posted } = await (deps.send ?? slackOwnerSend)(plan)
  ;(deps.log ?? logHqRouterSlackOwner)('post', result, {
    channel: posted?.channel ?? plan.channel,
    ts: posted?.ts ?? plan.threadTs,
    id: decided.id
  })
  if (result !== 'done') {
    return null
  }
  if (!posted) {
    return SENT_NO_PLACE
  }
  await deps
    .record({
      // Why the PostToolUse shape: the recorder reads it exactly as it reads the agent's own send.
      hook: {
        hook_event_name: 'PostToolUse',
        session_id: call.sessionId,
        tool_use_id: call.toolUseId,
        cwd: call.cwd,
        tool_name: call.toolName,
        tool_input: {
          ...call.toolInput,
          message: withOutgoingFooter(plan.text, release.footer),
          ...(plan.threadTs ? { thread_ts: plan.threadTs } : {})
        },
        tool_response: [{ type: 'text', text: slackOwnerPostResult(posted) }]
      },
      agentSessionId: call.agentSessionId
    })
    .catch((error: unknown) =>
      console.warn('[outgoing-approval] owner post not recorded:', decided.id, error)
    )
  return slackOwnerPostReply(call, posted, plan.threadTs)
}
