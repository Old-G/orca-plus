// Custom build (hq-plus-views): one held message on the phone — read from the Mac, decided here, sent once.
import { useState } from 'react'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { answerHeldMessage } from './approve-answer'
import { useDeniedToldOnce } from './approve-denied-once'
import type { HqpCardHold } from './hqp-card-hold'
import { HqpCardSettling, useHqpCardSettling } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import {
  MobileApproveDecision,
  type HqpApproveReply,
  type HqpHeldMessage
} from './MobileApproveDecision'
import { useApprovePreview } from './use-approve-preview'
import { useMobileApproveWords } from './use-mobile-approve-words'

export function MobileOutgoingReview({
  draftId,
  held,
  holdOf,
  sessionId,
  ctx
}: {
  draftId: string
  held: HqpHeldMessage
  holdOf: (settling: HqpCardSettling) => HqpCardHold
  sessionId: string | null
  ctx: HqpFeedContext
}) {
  const { client } = ctx
  const words = useMobileApproveWords()
  const dark = useMobileColorScheme() === 'dark'
  const [own] = useState(() => new HqpCardSettling())
  const settling = ctx.settling ?? own
  useHqpCardSettling(settling)
  const hold = holdOf(settling)
  const { preview, stop, failed, box } = useApprovePreview(client, draftId)
  const listed = useDeniedToldOnce(stop === 'denied')
  const told = listed || !!ctx.outbox
  const chat = ctx.chatOf(sessionId)

  const send = (reply: HqpApproveReply): void => {
    if (!client || !preview || !hold.begin()) {
      return
    }
    // Why: the card is gone from the screen by the time the Mac answers.
    void answerHeldMessage(client, preview, reply, words).then((reason) => {
      hold.end(reason)
      ctx.onChanged()
    })
  }

  const over = stop === 'mac-only' ? words.macOnly : stop === 'gone' ? words.gone : null
  const deniedHere = stop === 'denied' && !told ? words.denied : null
  // Why: without the permission the list already says so; a look that came through means it is given.
  const answered = stop === 'denied' || preview !== null
  const refused = answered && hold.reason === words.denied ? null : hold.reason
  return (
    <MobileApproveDecision
      preview={preview}
      held={held}
      hold={hold}
      spaces={ctx.spaces ?? []}
      words={words}
      dark={dark}
      box={box}
      busy={!client || settling.heldHidden(draftId)}
      error={over ?? refused}
      hint={failed ? words.failed : deniedHere}
      onSend={send}
      onOpenChat={chat ? () => ctx.openChat(chat) : null}
      onOpenLink={ctx.openLink}
    />
  )
}
