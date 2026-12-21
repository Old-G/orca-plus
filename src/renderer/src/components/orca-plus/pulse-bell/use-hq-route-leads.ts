// Custom build (hq-route-leads): reads what the Board reads to place a lead — its sessions, plans and the
// project pages — and hands back the leads of the chosen project.
import { useEffect, useMemo, useState } from 'react'
import { isHqChatLinksResult, type HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import { isHqSessionsResult } from '../../../../../shared/hq-plus-rpc-readers'
import type { HqSessionsResult } from '../../../../../shared/hq-sessions'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { useHqChatList } from '../hq/use-hq-chat-list'
import { useHqProjectPages } from '../hq/use-hq-project-pages'
import { findHqWorktreeId } from '../hq/hq-today-actions'
import { hqRouteLeads } from './hq-route-leads'
import type { HqRouteChat } from './hq-route-targets'

async function read(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const response = await window.api.runtime.call(params ? { method, params } : { method })
  return response.ok ? response.result : null
}

export function useHqRouteLeads(repoId: string | null): HqRouteChat[] {
  const { items } = useHqChatList()
  const pages = useHqProjectPages()
  const repos = useAppStore((state) => state.repos)
  const hqWorktreeId = useAppStoreFields(['settings', 'repos', 'worktreesByRepo'], (state) =>
    findHqWorktreeId(state.settings?.hqPath, state.repos, state.worktreesByRepo)
  )
  const [sessions, setSessions] = useState<HqSessionsResult | null>(null)
  const [chatLinks, setChatLinks] = useState<HqChatLinksResult | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all([
      read('hq.sessions').catch(() => null),
      read('hq.chatLinks', { leadTitleRoom: null }).catch(() => null)
    ]).then(([nextSessions, nextLinks]) => {
      if (live) {
        setSessions(isHqSessionsResult(nextSessions) ? nextSessions : null)
        setChatLinks(isHqChatLinksResult(nextLinks) ? nextLinks : null)
      }
    })
    return () => {
      live = false
    }
  }, [repoId])
  const slugs = useMemo(
    () =>
      new Map(pages.status === 'ready' ? pages.pages.map((page) => [page.repoId, page.slug]) : []),
    [pages]
  )
  return useMemo(
    () =>
      hqRouteLeads({
        repoId,
        items,
        sessions,
        chatLinks,
        repos,
        slugs,
        hqRepoId: hqWorktreeId ? getRepoIdFromWorktreeId(hqWorktreeId) : undefined
      }),
    [repoId, items, sessions, chatLinks, repos, slugs, hqWorktreeId]
  )
}
