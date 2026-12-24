// Custom build (hq-mobile-messenger): keeps the Mac's copy of HQ's chat list fresh for the phone,
// which has no dashboard of its own. Renders nothing; lives at the app root, apart from App's renders.
import { useEffect, useMemo, useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store'
import { hqChatRoleLeads, type HqChatRole } from '../../../../../shared/hq-chat-role'
import { splitHqActiveProjects } from './hq-active-projects'
import { groupHqChats, hqChatLeadRoleByName, type HqChatItem } from './hq-chat-list'
import { useHqChatSources } from './use-hq-chat-sources'
import { leadSummaryOf } from '@/components/native-chat/session/status/use-lead-summary'
import { buildHqChatWire } from './hq-chat-wire-build'
import { useHqChatList, useHqProjectColor } from './use-hq-chat-list'
import { useHqProjectPages } from './use-hq-project-pages'

const PUBLISH_DEBOUNCE_MS = 1_500
const NOW_TICK_MS = 5 * 60_000
const NO_KEPT: string[] = []

function Publisher(): null {
  const { items } = useHqChatList()
  const sources = useHqChatSources(items)
  const pages = useHqProjectPages(NOW_TICK_MS)
  const slugOf = useMemo(
    () =>
      new Map(pages.status === 'ready' ? pages.pages.map((page) => [page.repoId, page.slug]) : []),
    [pages]
  )
  const colorFor = useHqProjectColor()
  const now = useNow(NOW_TICK_MS)
  const kept = useAppStore((state) => state.settings?.hqKeptProjectIds) ?? NO_KEPT
  const generatedTitles = useAppStore((state) => state.settings?.tabAutoGenerateTitle === true)
  // Custom build (hq-lead-always-shown): the open chats launched as leads, by their recorded role.
  const sessionIds = useMemo(
    () =>
      items
        .flatMap((item) => {
          const sessionId = item.kind === 'chat' ? item.tab.entityId || null : null
          return sessionId ? [sessionId] : []
        })
        .sort()
        .join('\n'),
    [items]
  )
  const [roles, setRoles] = useState<Readonly<Record<string, HqChatRole>>>({})
  // Why `now`: a reassign can make an open worker the lead with no tab change; the tick rereads roles.
  useEffect(() => {
    let live = true
    const ids = sessionIds ? sessionIds.split('\n') : []
    void window.api.hqProjects
      .chatRoles?.(ids)
      ?.then((next) => {
        if (live) {
          setRoles(next)
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [sessionIds, now])
  const wire = useMemo(() => {
    // Why the name only as a fallback: a chat launched as a worker stays one whatever its title says.
    const isLead = (item: HqChatItem): boolean => {
      const sessionId = item.kind === 'chat' ? item.tab.entityId || null : null
      const recorded = sessionId ? roles[sessionId] : undefined
      return hqChatRoleLeads(recorded ?? hqChatLeadRoleByName(item))
    }
    const split = splitHqActiveProjects(items, kept, now, undefined, isLead)
    const groups = { ...groupHqChats(items), quiet: split.quiet }
    return buildHqChatWire(
      groups,
      split.active,
      colorFor,
      generatedTitles,
      isLead,
      leadSummaryOf
    ).map((item) => ({
      ...item,
      connectors: sources.get(item.key),
      slug: item.repoId ? slugOf.get(item.repoId) : undefined
    }))
  }, [items, kept, now, colorFor, generatedTitles, roles, sources, slugOf])
  useEffect(() => {
    const timer = setTimeout(() => {
      void window.api.hqProjects.publishChatList?.(wire)?.catch(() => undefined)
    }, PUBLISH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [wire])
  return null
}

export function HqChatListPublisher(): React.JSX.Element | null {
  // Why: a paired web client is a reader; only the Mac's own window owns the list.
  return isWebClientLocation() ? null : <Publisher />
}
