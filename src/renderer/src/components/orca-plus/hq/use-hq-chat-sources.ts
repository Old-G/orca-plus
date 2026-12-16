// Custom build (headquarters): publish only source labels for exact host + folder + session matches.
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { ConnectorSource } from '../../../../../shared/connectors/external-conversation-link'
import type { HqChatItem } from './hq-chat-list'

export function useHqChatSources(items: readonly HqChatItem[]) {
  const folderWorkspaces = useAppStore((state) => state.folderWorkspaces)
  const repos = useAppStore((state) => state.repos)
  const projectGroups = useAppStore((state) => state.projectGroups)
  return useMemo(() => {
    const links = new Map<string, ConnectorSource[]>()
    const state = { folderWorkspaces, repos, projectGroups }
    const index = new Map<string, Map<string, Set<ConnectorSource>>>()
    for (const item of items) {
      if (item.kind !== 'chat') {
        continue
      }
      const host = item.tab.executionHostId ?? item.card?.executionHostId
      const scope = parseWorkspaceKey(item.worktreeId)
      if (!host || scope?.type !== 'folder') {
        continue
      }
      const key = JSON.stringify([scope.folderWorkspaceId, host])
      let bySession = index.get(key)
      if (!bySession) {
        bySession = new Map()
        const folder = selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, host)
        for (const link of folder?.externalConversations ?? []) {
          if (link.opener?.role === 'member' || link.muted) {
            continue
          }
          const sources = bySession.get(link.sessionId) ?? new Set<ConnectorSource>()
          sources.add(link.source)
          bySession.set(link.sessionId, sources)
        }
        index.set(key, bySession)
      }
      const sources = bySession.get(item.tab.entityId)
      if (sources) {
        links.set(item.key, [...sources])
      }
    }
    return links
  }, [items, folderWorkspaces, repos, projectGroups])
}
