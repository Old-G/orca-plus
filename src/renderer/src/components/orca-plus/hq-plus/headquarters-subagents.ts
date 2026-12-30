// Custom build (feed-subagents): the subagents of the open chats for the Headquarters rows.
import { useAppStore } from '@/store'
import type { DashboardCardSubagent } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { HeadquartersSubagent } from '../../../../../shared/hq-plus-views/HeadquartersSubagents'
import type { HqChatItem } from '../hq/hq-chat-list'

function stateOf({ dotState, failed }: DashboardCardSubagent): HeadquartersSubagent['state'] {
  if (dotState === 'working') {
    return 'going'
  }
  if (dotState === 'done') {
    return 'done'
  }
  // A failed one is folded into `blocked`, but asks nobody for anything.
  return dotState === 'idle' || failed ? 'quiet' : 'needs'
}

/** When a subagent started: only the sidebar's row knows. */
function startOf(item: HqChatItem, id: string): number | undefined {
  const rows = useAppStore.getState().agentStatusByPaneKey.projection.list(item.worktreeId)
  return rows.find((row) => row.paneKey === id)?.startedAt || undefined
}

export function headquartersSubagents(
  chats: readonly HqChatItem[]
): Map<string, HeadquartersSubagent[]> {
  const bySession = new Map<string, HeadquartersSubagent[]>()
  for (const chat of chats) {
    if (chat.kind !== 'chat' || !chat.card?.subagents?.length) {
      continue
    }
    const session = chat.tab.entityId
    bySession.set(
      session,
      chat.card.subagents.map((subagent) => ({
        id: subagent.id,
        session,
        name: subagent.name,
        state: stateOf(subagent),
        startedAt: startOf(chat, subagent.id)
      }))
    )
  }
  return bySession
}
