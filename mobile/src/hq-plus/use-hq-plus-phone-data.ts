// Custom build (hq-plus-phone): what HQ+ on the phone reads from the Mac, polled while the screen is
// open (the phone has no bell stream) — the feed, the rooms, the chats, the waits and the people.
// Lighter than the desktop's reads: the feed from the start of the day (what the log shows; open
// decisions come however old). Custom build (hq-project-cards): the waits are read with the feed, as
// its project cards say whom we wait for.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { HqBoardWire } from '../../../src/shared/hq-board-wire'
import { readHqChatWireList, type HqChatWireItem } from '../../../src/shared/hq-chat-wire'
import { hqPlusDayStart } from '../../../src/shared/hq-plus-log'
import type { HqFeedResult } from '../../../src/shared/hq-plus-screen'
import type { HqPulse } from '../../../src/shared/hq-pulse-snapshot'
import type { HqSpace } from '../../../src/shared/hq-spaces'
import { hqPulseRead } from '../hq/hq-operations'
import { hqChatListRead, hqSpacesRead } from '../hq/hq-messenger-operations'
import { errorText, useMobileHqPoll } from '../hq/use-mobile-hq-poll'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  HQP_CLOSE_SETTLE_MS,
  hqpBoardWithout,
  hqpChatsOfTab,
  settleHqpClosedChats,
  type HqpChatListRead,
  type HqpClosedChat,
  type HqpClosedChats
} from './hq-plus-closed-chats'
import { hqPlusFeedRead, isHqPlusMacTooOld } from './hq-plus-phone-operations'

/** Shown instead of an error when the Mac predates HQ+ on the phone. */
export const HQ_PLUS_MAC_TOO_OLD = 'Update Orca+ on the Mac to use HQ+ on the phone.'

type Read<T> = (client: RpcClient) => Promise<{ value: T } | { error: string }>

function reader<T>(read: (client: RpcClient) => Promise<T>): Read<T> {
  return async (client) => {
    try {
      return { value: await read(client) }
    } catch (error) {
      return { error: isHqPlusMacTooOld(error) ? HQ_PLUS_MAC_TOO_OLD : errorText(error) }
    }
  }
}

const readFeed = reader<HqFeedResult>((client) =>
  runRpcOperation(client, hqPlusFeedRead, { since: hqPlusDayStart(Date.now()) })
)
const readSpaces = reader<HqSpace[]>(
  async (client) => (await runRpcOperation(client, hqSpacesRead)).spaces
)
const NO_CHATS: HqChatWireItem[] = []
const NONE_CLOSED: HqpClosedChats = new Map()
const readChats = reader<HqpChatListRead>(async (client) => {
  const startedAt = Date.now()
  return { list: readHqChatWireList(await runRpcOperation(client, hqChatListRead)), startedAt }
})
const readPulse = reader<HqPulse>((client) => runRpcOperation(client, hqPulseRead))

/** × on a chat, step by step: hidden from the press, back unless the Mac proves it closed. */
export type HqpChatClosing = {
  /** Hides the chat; the returned call tells how the close ended. */
  begin: (chat: HqChatWireItem) => (closed: boolean) => void
}

export type HqPlusPhoneData = {
  feed: HqFeedResult | null
  /** The day's whole feed, read beside the Board's: that one holds only what is still open. */
  day: HqFeedResult | null
  dayFailed: boolean
  spaces: HqSpace[]
  chats: HqChatWireItem[]
  /** The Mac's Board as it last worked it out; null until read, or when the Mac predates it. */
  board: HqBoardWire | null
  chatsLoading: boolean
  pulse: HqPulse | null
  /** The feed's own failure: the screen has nothing to show without it. */
  error: string | null
  loading: boolean
  reload: () => void
  closing: HqpChatClosing
}

export function useHqPlusPhoneData(
  client: RpcClient | null,
  room?: string | null,
  board = false,
  withDay = false
): HqPlusPhoneData {
  const read = useCallback(
    (rpc: RpcClient) =>
      room === undefined
        ? readFeed(rpc)
        : reader<HqFeedResult>((target) =>
            runRpcOperation(target, hqPlusFeedRead, { headquarters: { room, board } })
          )(rpc),
    [room, board]
  )
  const feed = useMobileHqPoll(client, read)
  const day = useMobileHqPoll(withDay ? client : null, readFeed)
  const spaces = useMobileHqPoll(client, readSpaces)
  const chats = useMobileHqPoll(client, readChats, true)
  // Custom build (hq-project-cards): the feed's cards count the waits, so they are always read.
  const pulse = useMobileHqPoll(client, readPulse)
  const { refresh: refreshFeed } = feed
  const { refresh: refreshDay } = day
  const { refresh: refreshChats } = chats
  const { refresh: refreshPulse } = pulse
  const reload = useCallback(() => {
    refreshFeed()
    refreshDay()
    refreshChats()
    refreshPulse()
  }, [refreshFeed, refreshDay, refreshChats, refreshPulse])
  const lastRead = chats.state.status === 'ready' ? chats.state.value : null
  const listed = lastRead?.list?.items ?? NO_CHATS
  const [closed, setClosed] = useState(NONE_CLOSED)
  const [closes, setCloses] = useState(0)
  useEffect(() => {
    if (lastRead) {
      setClosed((previous) => settleHqpClosedChats(previous, lastRead))
    }
  }, [lastRead])
  useEffect(() => {
    if (closes === 0) {
      return
    }
    reload()
    const timer = setTimeout(reload, HQP_CLOSE_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [closes, reload])
  const begin = useCallback(
    (chat: HqChatWireItem) => {
      const keys = hqpChatsOfTab(listed, chat)
      const mark = (entry: HqpClosedChat | null): void =>
        setClosed((previous) => {
          const next = new Map(previous)
          for (const key of keys) {
            if (entry) {
              next.set(key, entry)
            } else {
              next.delete(key)
            }
          }
          return next
        })
      mark({ state: 'closing' })
      return (done: boolean) => {
        mark(done ? { state: 'closed', at: Date.now(), after: null, gone: false } : null)
        setCloses((count) => count + 1)
      }
    },
    [listed]
  )
  const closing = useMemo(() => ({ begin }), [begin])
  const open = useMemo(
    () => (closed.size === 0 ? listed : listed.filter((chat) => !closed.has(chat.key))),
    [listed, closed]
  )
  const wire = lastRead?.list?.board ?? null
  const openBoard = useMemo(
    () => (wire && closed.size > 0 ? hqpBoardWithout(wire, closed) : wire),
    [wire, closed]
  )
  return {
    feed: feed.state.status === 'ready' ? feed.state.value : null,
    day: day.state.status === 'ready' ? day.state.value : null,
    dayFailed: day.state.status === 'error',
    spaces: spaces.state.status === 'ready' ? spaces.state.value : [],
    chats: open,
    board: openBoard,
    chatsLoading: chats.state.status === 'loading',
    pulse: pulse.state.status === 'ready' ? pulse.state.value : null,
    error: feed.state.status === 'error' ? feed.state.message : null,
    loading: feed.state.status === 'loading',
    reload,
    closing
  }
}
