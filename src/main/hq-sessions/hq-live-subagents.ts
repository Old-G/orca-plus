// HX T1 (owner 10.12): a chat whose subagents still run is neither closed nor handed on — closing it
// would drop their results, a successor would not get them. One check for every close and handoff path.
import type { AgentChildWorkView } from '../../shared/agent-status/child-work/agent-status-child-work-view'
import { structuredRunningChildWork } from '../../shared/agent-status/child-work/agent-child-work-listing'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

const SUBAGENT_KINDS = new Set(['agent', 'workflow'])
const FINISHED = new Set(['done', 'idle'])

/** What the hold reads of a child: the listing's own fields plus kind and state. */
export type HqChildWork = Pick<
  AgentChildWorkView,
  'id' | 'kind' | 'state' | 'membership' | 'parentChildWorkId'
>

/** Running subagents and workflows, as the chat's strip lists them; commands and monitors do not count. */
export function hqLiveSubagentCount(views: readonly HqChildWork[] | undefined): number {
  return structuredRunningChildWork(views ?? []).filter(
    (view) => SUBAGENT_KINDS.has(view.kind) && !FINISHED.has(view.state)
  ).length
}

/** Why the chat may not close or be handed on now; null when nothing of its own still runs. */
export function hqSubagentsHold(
  sessionId: string,
  read: (sessionId: string) => readonly HqChildWork[] | undefined = (id) =>
    getStructuredAgentSessionHost()?.reads.readChildWork(id)
): string | null {
  const count = hqLiveSubagentCount(read(sessionId))
  return count > 0 ? `${count} subagent${count === 1 ? '' : 's'} still running` : null
}
