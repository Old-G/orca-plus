// Custom build (P7a, P7b): a chat opened from Progress on the phone — the recorded one itself; the chat its
// work went on in is offered beside it, as on the Mac.
import { useCallback, useRef, useState } from 'react'
import type { HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { hqChatSessionHref } from '../hq/MobileHqChatList'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { hqPlusPhoneChatOf } from './hq-plus-phone-feed'
import { reopenHqChat } from './reopen-hq-chat'
import { hqProgressChatNext, hqProgressChatPlace } from './use-mobile-hq-progress'

type Named = { sessionId: string; name: string }
export type HqProgressChatSaid =
  | { kind: 'chatless'; name: string }
  | { kind: 'opening' | 'opened' | 'failed'; chat: Named; next: Named | null }

export function useMobileHqProgressChat({
  client,
  hostId,
  chats,
  noTitle,
  onNavigate
}: {
  client: RpcClient | null
  hostId: string | undefined
  chats: readonly HqChatWireItem[]
  noTitle: string
  onNavigate: (href: string) => void
}): {
  said: HqProgressChatSaid | null
  openChat: (sessionId: string, title: string | null) => Promise<void>
  sayChatless: (name: string) => void
  /** Another press: what was said goes, and a chat on its way does not open. */
  drop: () => void
  hide: () => void
  leave: () => void
} {
  const [said, setSaid] = useState<HqProgressChatSaid | null>(null)
  const press = useRef(0)

  const drop = useCallback(() => {
    press.current += 1
    setSaid(null)
  }, [])
  const leave = useCallback(() => {
    // Why: a chat still on its way must not open over what the owner went to.
    press.current += 1
    setSaid((last) => (last?.kind === 'opened' ? last : null))
  }, [])

  const openChat = async (sessionId: string, title: string | null): Promise<void> => {
    if (said?.kind === 'opening' && said.chat.sessionId === sessionId) {
      return
    }
    drop()
    const mine = press.current
    const current = (): boolean => mine === press.current
    const listed = hqPlusPhoneChatOf(chats, sessionId)
    const chat = { sessionId, name: listed?.title || title || noTitle }
    /** Only while this very press is what the screen speaks of, on it or behind the open chat. */
    const say = (some: Partial<{ kind: 'opened' | 'failed'; next: Named }>): void =>
      setSaid((last) =>
        last && 'chat' in last && last.chat === chat ? { ...last, ...some } : last
      )
    const href = listed && hostId ? hqChatSessionHref(hostId, listed) : null
    setSaid({ kind: href ? 'opened' : 'opening', chat, next: null })
    if (client) {
      void runRpcOperation(client, hqProgressChatNext, { sessionId, next: true })
        .then(({ next }) => {
          if (next) {
            say({ next: { sessionId: next.sessionId, name: next.name ?? noTitle } })
          }
        })
        // The chat itself opens without it.
        .catch(() => {})
    }
    if (href) {
      onNavigate(href)
      return
    }
    let opened: string | null = null
    try {
      const place = client && (await runRpcOperation(client, hqProgressChatPlace, { sessionId }))
      if (client && hostId && place?.worktreeId && current()) {
        const { worktreeId } = place
        opened = await reopenHqChat({ client, current, hostId, sessionId, worktreeId })
      }
    } catch {
      opened = null
    }
    if (!current()) {
      return
    }
    say({ kind: opened ? 'opened' : 'failed' })
    if (opened) {
      onNavigate(opened)
    }
  }

  return {
    said,
    openChat,
    sayChatless: (name) => setSaid({ kind: 'chatless', name }),
    drop,
    hide: () => setSaid((last) => (last?.kind === 'opening' ? last : null)),
    leave
  }
}
