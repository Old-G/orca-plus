// Custom build (agent-permission): what a chat asks the owner itself — a go-ahead, an answer it did not take,
// its own draft — on the phone: read from the Mac, answered there once, a note alone decides nothing.
import { useRef, useState } from 'react'
import type { HqPlusCard } from '../../../src/shared/hq-plus-log'
import {
  HQ_PERMISSION_JOURNAL_SOURCE,
  HQ_PERMISSION_RESEND_SOURCE
} from '../../../src/shared/pulse-permission'
import type { BoardAsk } from '../../../src/shared/rpc-contract/hq-board-params'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { answerGoAhead, sendDraftViaHq, type HqpGoAheadReply } from './approve-answer'
import { useDeniedToldOnce } from './approve-denied-once'
import { tellHqPlusPhoneAsker } from './hq-plus-phone-actions'
import { HqpCardSettling, useHqpCardSettling } from './hqp-card-settling'
import type { HqpFeedContext } from './mobile-hq-plus-feed-context'
import type { MobileApproveWords } from './mobile-approve-copy'
import {
  MobileApproveDecision,
  type HqpApproveReply,
  type HqpGoAhead
} from './MobileApproveDecision'
import { useHqpCardChat } from './use-hqp-card-chat'
import { useApprovePreview } from './use-approve-preview'
import { useMobileApproveWords } from './use-mobile-approve-words'

/** What the feed's own row says, until the Mac's look at it comes. */
function askOfCard({ entry, sessionId }: HqPlusCard): BoardAsk {
  const kind =
    entry?.source === HQ_PERMISSION_RESEND_SOURCE
      ? 'again'
      : entry?.source === HQ_PERMISSION_JOURNAL_SOURCE
        ? 'request'
        : 'draft'
  return { kind, chat: !!(entry?.sessionId ?? sessionId) }
}

function viewOf(
  ask: BoardAsk,
  read: boolean,
  { goAhead: words }: MobileApproveWords,
  send: (note: string) => Promise<boolean>
): HqpGoAhead {
  if (ask.kind === 'draft') {
    // Why: until the Mac says so, the feed's row may be a held message, whose Approve is another card's.
    return {
      title: read ? words.draftTitle : words.unreadTitle,
      ...(read
        ? { only: { label: words.sendViaHq, outcome: 'approved' as const }, drop: words.drop }
        : { only: { label: words.drop, outcome: 'rejected' as const } }),
      said: read ? words.draftSaid : words.unreadSaid,
      tell: null
    }
  }
  if (ask.kind === 'again') {
    return {
      title: words.againTitle,
      only: { label: words.again, outcome: 'approved' },
      said:
        ask.given === 'approved'
          ? words.againApproved
          : ask.given === 'rejected'
            ? words.againRejected
            : words.againSaid,
      tell: { hint: words.againHint, to: words.againTo, send }
    }
  }
  return {
    title: ask.chat ? words.requestTitle : words.requestTitleNew,
    said: null,
    tell: { hint: words.requestHint, to: ask.chat ? words.requestTo : words.requestToNew, send }
  }
}

function replyOf(ask: BoardAsk, pressed: HqpApproveReply, note: string): HqpGoAheadReply {
  if (ask.kind !== 'request') {
    return { action: ask.kind === 'again' ? 'again' : 'drop' }
  }
  return {
    action: pressed.action === 'reject' ? 'reject' : 'approve',
    ...(note ? { note } : {})
  }
}

export function MobileGoAheadReview({
  card,
  draftId,
  ctx
}: {
  card: HqPlusCard
  draftId: string
  ctx: HqpFeedContext
}) {
  const { client } = ctx
  const words = useMobileApproveWords()
  const dark = useMobileColorScheme() === 'dark'
  const [own] = useState(() => new HqpCardSettling())
  const settling = ctx.settling ?? own
  useHqpCardSettling(settling)
  const hold = settling.of(card, client)
  const { preview, stop, failed, box } = useApprovePreview(client, draftId, 'ask')
  const listed = useDeniedToldOnce(stop === 'denied')
  const toChat = useHqpCardChat(ctx, card.id, card.sessionId)
  const telling = useRef(false)
  const [told, setTold] = useState<{ busy: boolean; error: string | null }>({
    busy: false,
    error: null
  })
  const ask = preview?.ask ?? askOfCard(card)
  const title = preview?.title ?? card.title.replace(/^(Approve|Permission):\s*/, '')

  const send = (pressed: HqpApproveReply, note = ''): void => {
    // Why: Send again repeats the saved answer, so a note still typed would be lost with the card.
    if (ask.kind === 'again' && note) {
      setTold({ busy: false, error: words.goAhead.againNote })
      return
    }
    if (!client || !preview || telling.current) {
      return
    }
    setTold({ busy: false, error: null })
    if (!hold.begin()) {
      return
    }
    // Why: the card is gone from the screen by the time the Mac answers.
    const answered =
      ask.kind === 'draft' && pressed.action !== 'reject'
        ? sendDraftViaHq(client, card.id, preview, words)
        : answerGoAhead(client, preview, replyOf(ask, pressed, note), words)
    void answered.then((reason) => {
      hold.end(reason)
      ctx.onChanged()
    })
  }
  const tell = async (note: string): Promise<boolean> => {
    if (!client || telling.current || settling.hidden(card)) {
      return false
    }
    telling.current = true
    setTold({ busy: true, error: null })
    const result = await tellHqPlusPhoneAsker(
      client,
      card,
      { title, note, decided: ask.kind === 'again' },
      ctx.hqPath
    )
    telling.current = false
    setTold({ busy: false, error: result.ok ? null : result.message })
    return result.ok
  }

  const over =
    stop === 'mac-only' && ask.kind !== 'draft'
      ? words.macOnly
      : stop === 'gone'
        ? words.gone
        : null
  const deniedHere = stop === 'denied' && !listed && !ctx.outbox ? words.denied : null
  const answered = stop === 'denied' || preview !== null
  const refused = answered && hold.reason === words.denied ? null : hold.reason
  return (
    <MobileApproveDecision
      preview={preview}
      held={{
        place: null,
        title,
        head: title,
        text: card.body ?? '',
        unread: false,
        at: card.at,
        canEdit: false
      }}
      hold={hold}
      spaces={[]}
      words={words}
      dark={dark}
      box={box}
      busy={!client || told.busy || settling.hidden(card)}
      error={over ?? told.error ?? toChat.error ?? refused}
      hint={toChat.note ?? (failed ? words.failed : deniedHere)}
      goAhead={viewOf(ask, preview !== null, words, tell)}
      onSend={send}
      onOpenChat={toChat.open}
      onOpenLink={ctx.openLink}
    />
  )
}
