// Custom build (hq-chat-open): a chat tapped in HQ+ shows alone and Back returns to HQ+. The pane stays in
// its own param: `paneKey` is a one-shot request the session screen spends.
export const HQ_ORIGIN_PARAM = 'from'
export const HQ_PANE_PARAM = 'hqPane'
const HQ_ORIGIN = 'hq'

export function hqChatQuery(paneKey: string): string {
  return `${HQ_ORIGIN_PARAM}=${HQ_ORIGIN}&${HQ_PANE_PARAM}=${encodeURIComponent(paneKey)}`
}

export function hqChatPaneOf(params: { from?: unknown; hqPane?: unknown }): string | null {
  return params.from === HQ_ORIGIN && typeof params.hqPane === 'string' && params.hqPane !== ''
    ? params.hqPane
    : null
}
