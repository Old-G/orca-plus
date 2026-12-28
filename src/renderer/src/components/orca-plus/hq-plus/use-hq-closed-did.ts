// Custom build (hq-closed-did, owner 27.12): what the closed chats on view did, read once per last activity.
import { useEffect, useRef, useState } from 'react'
import { hqResultField } from '../../../../../shared/hq-plus-rpc-readers'
import { hqLastTouchedAt, type HqLiveSession } from '../../../../../shared/hq-sessions'
import { HQ_CLOSED_DID_MAX } from '../../../../../shared/rpc-contract/hq-journal-params'
import { hqPlusCall } from './use-hq-plus-data'

const keyOf = (chat: HqLiveSession): string => `${chat.sessionId}:${hqLastTouchedAt(chat)}`

export function useHqClosedDid(
  chats: readonly HqLiveSession[],
  shown: boolean,
  now: number
): (chat: HqLiveSession) => string | null {
  const [did, setDid] = useState<ReadonlyMap<string, string>>(new Map())
  const asked = useRef(new Set<string>())
  const failedAt = useRef<number | null>(null)

  useEffect(() => {
    // Why by `now`: a failed read is asked again on the Board's next tick, not on every render.
    if (!shown || failedAt.current === now) {
      return
    }
    const unread = chats
      .filter((chat) => !asked.current.has(keyOf(chat)))
      .slice(0, HQ_CLOSED_DID_MAX)
    if (unread.length === 0) {
      return
    }
    for (const chat of unread) {
      asked.current.add(keyOf(chat))
    }
    void hqPlusCall('hq.closedDid', { sessionIds: unread.map((chat) => chat.sessionId) }).then(
      (answer) => {
        if (!answer.ok) {
          console.warn('[hq-closed-did] the answers could not be read:', answer.message)
          failedAt.current = now
          for (const chat of unread) {
            asked.current.delete(keyOf(chat))
          }
          return
        }
        failedAt.current = null
        const said = hqResultField(answer.result, 'did')
        setDid(
          (before) =>
            new Map([
              ...before,
              ...unread.flatMap((chat) => {
                const text = hqResultField(said, chat.sessionId)
                return typeof text === 'string' ? [[keyOf(chat), text] as const] : []
              })
            ])
        )
      }
    )
  }, [chats, shown, now])

  return (chat) => did.get(keyOf(chat)) ?? null
}
