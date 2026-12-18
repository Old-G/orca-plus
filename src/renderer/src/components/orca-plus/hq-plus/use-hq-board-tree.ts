import { useCallback, useEffect, useState } from 'react'
import { isHqChatLinksResult, type HqChatLinksResult } from '../../../../../shared/hq-chat-links'
import type { HqSessionsResult } from '../../../../../shared/hq-sessions'
import { isHqSessionsResult } from '../../../../../shared/hq-plus-rpc-readers'
import { hqPlusSameAs } from './hq-plus-data-reads'

type Room = string | null | undefined
type Result = PromiseSettledResult<unknown>
type Read = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export function useHqBoardTree(
  enabled: boolean,
  room: Room,
  call: Read,
  seen: { current: Map<string, string> }
) {
  const [sessions, setSessions] = useState<HqSessionsResult | null>(null)
  const [links, setLinks] = useState<{ room: Room; value: HqChatLinksResult } | null>(null)
  const publish = useCallback(
    (requested: Room, tree: Result, live: Result) => {
      if (
        tree.status === 'fulfilled' &&
        isHqChatLinksResult(tree.value) &&
        !hqPlusSameAs(seen, 'chatLinks', [requested, tree.value])
      ) {
        setLinks({ room: requested, value: tree.value })
      }
      if (
        live.status === 'fulfilled' &&
        isHqSessionsResult(live.value) &&
        !hqPlusSameAs(seen, 'sessions', live.value)
      ) {
        setSessions(live.value)
      }
    },
    [seen]
  )

  // A cold Headquarters visit primes only the tree, without mounting the feed or starting a poll.
  useEffect(() => {
    if (enabled || links?.room === room || document.hidden) {
      return
    }
    let stale = false
    const start = window.setTimeout(() => {
      if (document.hidden) {
        return
      }
      void Promise.allSettled([
        call('hq.chatLinks', { leadTitleRoom: room }),
        call('hq.sessions')
      ]).then(([tree, live]) => {
        if (!stale) {
          publish(room, tree, live)
        }
      })
    }, 500)
    return () => {
      stale = true
      window.clearTimeout(start)
    }
  }, [enabled, room, links, call, publish])

  return { sessions, chatLinks: links && links.room === room ? links.value : null, publish }
}
