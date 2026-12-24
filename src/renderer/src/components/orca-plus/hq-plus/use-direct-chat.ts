// Custom build (headquarters): the chat the panel shows by itself, not through a work's card.
import { useEffect, useRef, useState } from 'react'
import type { HeadquartersCard } from '../../../../../shared/hq-headquarters'
import type { HqChatItem } from '../hq/hq-chat-list'
import { rememberedHqChat } from '../hq/hq-chat-open'
import { onHqTabRequested, takeRequestedHqTab } from '../hq/hq-view'
import { clearEndedLine } from './headquarters-selection'

export function useDirectChat({
  chats,
  cards,
  ready,
  reload,
  setDetails,
  showBoard
}: {
  chats: readonly HqChatItem[]
  cards: readonly HeadquartersCard[]
  /** The room's works are read. */
  ready: boolean
  reload: () => void
  setDetails: (open: boolean) => void
  showBoard: () => void
}) {
  const [asked] = useState(takeRequestedHqTab)
  const [direct, setDirect] = useState(() => (asked === 'chats' ? rememberedHqChat() : null))
  // Why: a bell line can open HQ+ on a page only the Board has, before this screen listens.
  useEffect(() => {
    if (asked && asked !== 'chats') {
      showBoard()
    }
  }, [asked, showBoard])
  /** The remembered chat just opened, until its card is read and its line cleared. */
  const recalled = useRef(direct)
  useEffect(
    () =>
      onHqTabRequested((tab) => {
        if (tab !== 'chats') {
          showBoard()
          return
        }
        takeRequestedHqTab()
        const remembered = rememberedHqChat()
        recalled.current = remembered
        setDirect(remembered)
        setDetails(false)
      }),
    [setDetails, showBoard]
  )
  useEffect(() => {
    const item = chats.find((chat) => chat.key === recalled.current)
    if (item?.kind !== 'chat' || !ready) {
      return
    }
    recalled.current = null
    if (item.key === direct) {
      clearEndedLine(
        cards.find((card) => card.lead === item.tab.entityId),
        reload
      )
    }
  }, [cards, chats, direct, ready, reload])
  return [direct, setDirect] as const
}
