// Custom build (outgoing-approval): a held outgoing call in the bell — read the whole text, then approve,
// edit or reject. The agent waits on this answer.
import React, { useEffect, useState } from 'react'
import {
  hqCardsWatched,
  hqInboxCardId,
  heldHqDrafts,
  refuseSecondHqAnswer,
  settleHqCard,
  useHqCardSettleError
} from '../hq-plus/hq-card-settling'
import { HqCardToChatButton } from '../hq-plus/HqCardToChatButton'
import { toast } from 'sonner'
import type { PulseApprovalOutcome, PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  OUTGOING_APPROVAL_ACTION,
  outgoingApprovalHeadChannel,
  outgoingApprovalHeadProject,
  outgoingPlaceInPickedThread,
  splitOutgoingApprovalBody
} from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import {
  HqPlusApproveDecision,
  type HqPlusApprovePicked
} from '../../../../../shared/hq-plus-views/HqPlusApproveDecision'
import { hqSpaceWrongChannel } from '../../../../../shared/hq-spaces'
import { translate } from '@/i18n/i18n'
import { answerOutgoingApproval } from './answer-outgoing-approval'
import { useOutgoingApprovalOptions } from './use-outgoing-approval-options'
import { outgoingApprovalControls, outgoingApprovalWords } from './outgoing-approval-look'
import type { OutgoingApprovalChoice } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import { hqSpaceStripeStyle, useHqSpaces } from '../hq/use-hq-spaces'

/** Custom build (hq-plus-instant): the card leaves on the click; what he typed and picked waits here,
 *  so a refused answer comes back as he left it. */
const approvalDrafts = heldHqDrafts<HqPlusApprovePicked>()

/** The decision itself — what is held, its whole text, and Approve / Edit / Reject — shared by the
 *  bell's card and the toast that pops for it. */
export function OutgoingApprovalDecision({
  item,
  onOpenChat = null,
  onLeave,
  growsUp = false
}: {
  item: PulseInboxItem
  /** Custom build (hq-plus-approve-to-chat): opens the chat that asked; decides nothing. */
  onOpenChat?: (() => void) | null
  /** Closes the bell over the chat being opened. */
  onLeave?: () => void
  /** Custom build (hq-approve-steady): the box is pinned at its bottom (a toast), so a line added
   *  below the buttons lifts them. */
  growsUp?: boolean
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const cardId = hqInboxCardId(item.id)
  const [kept] = useState(() => approvalDrafts.read(cardId))
  const [editing, setEditing] = useState<string | null>(kept?.editing ?? null)
  const error = useHqCardSettleError([cardId])
  const [threadTs, setThreadTs] = useState<string | null>(kept?.threadTs ?? null)
  // Custom build (router v2 T1): the work the owner picked on the card; null keeps the card's own.
  const [workId, setWorkId] = useState<string | null>(kept?.workId ?? null)
  // Custom build (HX T2c): «Always for this», kept only with a plain Approve.
  const [always, setAlways] = useState(kept?.always ?? false)
  useEffect(
    () => approvalDrafts.keep(cardId, { editing, threadTs, workId, always }),
    [cardId, editing, threadTs, workId, always]
  )
  const options = useOutgoingApprovalOptions(item.refId)
  const { place: storedPlace, head, text } = splitOutgoingApprovalBody(item.body)
  // Custom build (hq-spaces): a message about to leave through another workspace's messenger.
  const { spaces } = useHqSpaces()
  const channel = outgoingApprovalHeadChannel(head)
  const wrongSpace = hqSpaceWrongChannel(spaces, outgoingApprovalHeadProject(head), channel)

  const decide = (
    outcome: PulseApprovalOutcome,
    editedText?: string,
    extra: OutgoingApprovalChoice = {}
  ): void => {
    const { refId } = item
    // Why also in flight: the same card may be answered in the feed, the popup and the bell.
    if (!refId || busy || refuseSecondHqAnswer(cardId)) {
      return
    }
    // Why busy stays on success: the card is decided, wherever it is still drawn.
    setBusy(true)
    // Why again: the same card open elsewhere may have written its own picks since.
    approvalDrafts.keep(cardId, { editing, threadTs, workId, always })
    settleHqCard(
      cardId,
      async () => {
        const result = await answerOutgoingApproval(refId, outcome, editedText, {
          ...(threadTs ? { threadTs } : {}),
          ...(workId ? { workId } : {}),
          ...extra
        })
        if (result.ok) {
          approvalDrafts.drop(cardId)
        }
        return result
      },
      {
        decides: true,
        onFailed: (message) => {
          setBusy(false)
          // Why: with HQ+ closed meanwhile, nobody sees the card come back.
          if (!hqCardsWatched()) {
            toast.error(message)
          }
        }
      }
    )
  }

  return (
    <HqPlusApproveDecision
      place={outgoingPlaceInPickedThread(storedPlace, threadTs !== null)}
      title={translate(`auto.pulseBell.kind.${item.kind}.${item.urgency}`, item.title)}
      head={head}
      text={text}
      unread={item.readAt === null}
      at={item.createdAt}
      canEdit={item.actions.some((action) => action.id === OUTGOING_APPROVAL_ACTION.edit)}
      wrongChannel={
        wrongSpace
          ? { space: wrongSpace.name, channel: head.split(' · ')[0] ?? channel ?? '' }
          : null
      }
      options={options}
      picked={{ editing, threadTs, workId, always }}
      busy={busy}
      error={error}
      growsUp={growsUp}
      words={outgoingApprovalWords()}
      {...outgoingApprovalControls}
      toChat={<HqCardToChatButton item={item} onOpenChat={onOpenChat} onPress={onLeave} />}
      onEdit={setEditing}
      onThread={setThreadTs}
      onWork={setWorkId}
      onAlways={setAlways}
      onOpenLink={(url) => void window.api.shell.openUrl(url)}
      onDecide={decide}
    />
  )
}

export function OutgoingApprovalCard({
  item,
  onLeave
}: {
  item: PulseInboxItem
  onLeave?: () => void
}): React.JSX.Element {
  // Custom build (hq-spaces): the workspace the message goes out from, as a thin stripe.
  const spaces = useHqSpaces()
  const project = outgoingApprovalHeadProject(splitOutgoingApprovalBody(item.body).head)
  return (
    <li
      style={hqSpaceStripeStyle(spaces.stripeOf({ project }))}
      className="flex flex-col gap-1.5 rounded-md px-2 py-2 hover:bg-accent"
    >
      <OutgoingApprovalDecision item={item} onLeave={onLeave} />
    </li>
  )
}

/** Custom build (approval-toast): the same decision popped bottom-right, so a held call is seen
 *  without opening the bell. */
export function OutgoingApprovalToast({ item }: { item: PulseInboxItem }): React.JSX.Element {
  const spaces = useHqSpaces()
  const project = outgoingApprovalHeadProject(splitOutgoingApprovalBody(item.body).head)
  return (
    <div
      style={hqSpaceStripeStyle(spaces.stripeOf({ project }))}
      role="alertdialog"
      aria-label={translate(`auto.pulseBell.kind.${item.kind}.${item.urgency}`, item.title)}
      className="flex w-[var(--width)] max-w-[calc(100vw-32px)] flex-col gap-1.5 rounded-lg border border-destructive/50 bg-popover p-3 text-popover-foreground shadow-xs"
    >
      {/* Custom build (hq-approve-steady): sonner pins a bottom-right toast at its bottom edge. */}
      <OutgoingApprovalDecision item={item} growsUp />
    </div>
  )
}
