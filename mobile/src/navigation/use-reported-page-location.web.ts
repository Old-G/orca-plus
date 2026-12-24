import { useEffect } from 'react'
import { useGlobalSearchParams, useSegments } from 'expo-router'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import { firstParam, readWorkspaceRouteExecutionHost } from './route-param-reader'
import { workspaceRouteHref } from './workspace-execution-host'
import { STANDALONE_SESSION_PARAM } from './host-stack-navigation'
import { hqChatPaneOf, hqChatQuery } from './hq-chat-route'

// Tell the shell which session this document shows, so it can treat a notification for it as already seen.
export function useReportedPageLocation(): void {
  const client = usePageBridgeClient()
  const segments = useSegments()
  const params = useGlobalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    executionHost?: string | string[]
    standalone?: string | string[]
    from?: string | string[]
    hqPane?: string | string[]
  }>()
  const host = `/h/${encodeURIComponent(firstParam(params.hostId))}`
  const worktreeId = firstParam(params.worktreeId)
  // Keep standalone so a restored document again opens without the list beneath.
  const standalone = firstParam(params[STANDALONE_SESSION_PARAM]) === '1'
  // Keep the HQ+ chat so a restored document again shows it alone over HQ+.
  const hqPane = hqChatPaneOf({ from: firstParam(params.from), hqPane: firstParam(params.hqPane) })
  const query = [
    ...(standalone ? [`${STANDALONE_SESSION_PARAM}=1`] : []),
    ...(hqPane ? [`paneKey=${encodeURIComponent(hqPane)}`, hqChatQuery(hqPane)] : [])
  ].join('&')
  const href =
    segments.at(-2) === 'session' && worktreeId !== ''
      ? workspaceRouteHref(
          `${host}/session/${encodeURIComponent(worktreeId)}${query === '' ? '' : `?${query}`}`,
          readWorkspaceRouteExecutionHost(params.executionHost)
        )
      : host
  useEffect(() => {
    client.notifyPageLocation(href)
  }, [client, href])
}
