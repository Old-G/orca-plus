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
import { toast } from 'sonner'
import { TriangleAlert } from 'lucide-react'
import type { PulseApprovalOutcome, PulseInboxItem } from '../../../../../shared/pulse-types'
import {
  OUTGOING_APPROVAL_ACTION,
  outgoingApprovalHeadChannel,
  outgoingApprovalHeadProject,
  outgoingPlaceInPickedThread,
  splitOutgoingApprovalBody
} from '../../../../../shared/outgoing-approval/outgoing-approval-bell'
import { hqSpaceWrongChannel } from '../../../../../shared/hq-spaces'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { formatRelativeTime } from '@/components/activity/threads/activity-thread-presentation'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import { answerOutgoingApproval } from './answer-outgoing-approval'
import { useOutgoingApprovalOptions } from './use-outgoing-approval-options'
import { OutgoingApprovalVenue } from './OutgoingApprovalVenue'
import { OutgoingApprovalSource } from './OutgoingApprovalSource'
import { OutgoingApprovalWork } from './OutgoingApprovalWork'
import { OutgoingApprovalAlways } from './OutgoingApprovalAlways'
import { useSteadyClick } from './use-steady-click'
import type { OutgoingApprovalChoice } from '../../../../../shared/outgoing-approval/outgoing-approval-options'
import { hqSpaceStripeStyle, useHqSpaces } from '../hq/use-hq-spaces'

/** Custom build (hq-plus-instant): the card leaves on the click; what he typed and picked waits here,
 *  so a refused answer comes back as he left it. */
type ApprovalDraft = {
  editing: string | null
  withFooter: boolean
  threadTs: string | null
  workId: string | null
  always: boolean
}
const approvalDrafts = heldHqDrafts<ApprovalDraft>()

/** The decision itself — what is held, its whole text, and Approve / Edit / Reject — shared by the
 *  bell's card and the toast that pops for it. */
export function OutgoingApprovalDecision({
  item,
  onOpenChat = null,
  growsUp = false
}: {
  item: PulseInboxItem
  /** Custom build (hq-plus-approve-to-chat): opens the chat that asked; decides nothing. */
  onOpenChat?: (() => void) | null
  /** Custom build (hq-approve-steady): the box is pinned at its bottom (a toast), so a line added
   *  below the buttons lifts them. */
  growsUp?: boolean
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const cardId = hqInboxCardId(item.id)
  const [kept] = useState(() => approvalDrafts.read(cardId))
  const [editing, setEditing] = useState<string | null>(kept?.editing ?? null)
  const error = useHqCardSettleError([cardId])
  const [withFooter, setWithFooter] = useState(kept?.withFooter ?? true)
  const [threadTs, setThreadTs] = useState<string | null>(kept?.threadTs ?? null)
  // Custom build (router v2 T1): the work the owner picked on the card; null keeps the card's own.
  const [workId, setWorkId] = useState<string | null>(kept?.workId ?? null)
  // Custom build (HX T2c): «Always for this», kept only with a plain Approve.
  const [always, setAlways] = useState(kept?.always ?? false)
  useEffect(
    () => approvalDrafts.keep(cardId, { editing, withFooter, threadTs, workId, always }),
    [cardId, editing, withFooter, threadTs, workId, always]
  )
  const options = useOutgoingApprovalOptions(item.refId)
  const footer =
    (workId ? options.work?.choices.find((choice) => choice.id === workId)?.footer : null) ??
    options.footer
  const steady = useSteadyClick()
  const { place: storedPlace, head, text } = splitOutgoingApprovalBody(item.body)
  const place = outgoingPlaceInPickedThread(storedPlace, threadTs !== null)
  // Custom build (hq-spaces): a message about to leave through another workspace's messenger.
  const { spaces } = useHqSpaces()
  const channel = outgoingApprovalHeadChannel(head)
  const wrongSpace = hqSpaceWrongChannel(spaces, outgoingApprovalHeadProject(head), channel)
  const canEdit = item.actions.some((action) => action.id === OUTGOING_APPROVAL_ACTION.edit)
  // Why above the buttons in a toast and last elsewhere: a note that appears must not move them.
  const heldNote = steady.held ? (
    <p role="status" className="text-xs text-muted-foreground">
      {translate(
        'auto.outgoingApproval.movedUnderPointer',
        'The card moved under the pointer — nothing was sent. Point at the button you want and click again.'
      )}
    </p>
  ) : null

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
    approvalDrafts.keep(cardId, { editing, withFooter, threadTs, workId, always })
    settleHqCard(
      cardId,
      async () => {
        const result = await answerOutgoingApproval(refId, outcome, editedText, {
          footer: withFooter,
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
    // Custom build (hq-approve-steady): a button takes a click only where the pointer saw it.
    <div ref={steady.ref} className="contents" onClickCapture={steady.onClickCapture}>
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {/* Custom build (approve-slack-place): a Slack message's card opens with where it lands —
              `DM: Name`, `Thread in #channel: Name` — named from the call's own ids. */}
          {place ? (
            <p
              data-approval-place="true"
              className={cn(
                'text-sm break-words text-foreground',
                item.readAt === null ? 'font-semibold' : 'font-medium'
              )}
            >
              {place}
            </p>
          ) : (
            <p className={cn('truncate text-sm', item.readAt === null && 'font-semibold')}>
              {translate(`auto.pulseBell.kind.${item.kind}.${item.urgency}`, item.title)}
            </p>
          )}
          {/* Custom build (outgoing-approval-target): where it goes and from which chat, wrapped. */}
          <p className="text-xs break-words text-muted-foreground" title={head}>
            {head}
          </p>
        </div>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {formatRelativeTime(item.createdAt)}
        </span>
      </div>
      {wrongSpace ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/50 bg-destructive/10 px-2 py-1 text-xs text-destructive"
        >
          {translate(
            'auto.outgoingApproval.wrongChannel',
            '{{space}} does not use {{channel}} — this goes out from the {{channel}} connected to Orca+.',
            { space: wrongSpace.name, channel: head.split(' · ')[0] ?? channel ?? '' }
          )}
        </p>
      ) : null}
      {/* Custom build (hq-approve-source): the message this answers, above the draft. */}
      <OutgoingApprovalSource source={options.source} />
      {editing === null ? (
        <pre className="scrollbar-sleek max-h-[70vh] overflow-auto rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 font-sans text-[13.5px] leading-[1.5] whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
          {text}
        </pre>
      ) : (
        <Textarea
          variant="code"
          rows={6}
          value={editing}
          autoFocus
          aria-label={translate('auto.outgoingApproval.editLabel', 'Text to send')}
          onChange={(event) => setEditing(event.target.value)}
        />
      )}
      {/* Custom build (hq-approve-steady): the buttons sit right under the text; what loads later
          (footer, another venue) appears below them, so Approve never moves under the pointer. The
          mark lets HQ+ style this row alone — its rule on any .justify-end also painted «Ask in … instead»
          as Approve, right under it. */}
      {growsUp ? heldNote : null}
      <div className="flex justify-end gap-1" data-approval-decide="true">
        {editing === null ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                decide('approved', undefined, always && threadTs === null ? { always: true } : {})
              }
            >
              {translate('auto.pulseBell.action.approve', 'Approve')}
            </Button>
            {canEdit ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setEditing(text)}
              >
                {translate('auto.pulseBell.action.edit', 'Edit')}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => decide('rejected')}
            >
              {translate('auto.pulseBell.action.reject', 'Reject')}
            </Button>
            {onOpenChat ? (
              <Button type="button" size="xs" variant="ghost" onClick={onOpenChat}>
                {translate('auto.hqPlus.toChat', 'To chat')}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy || !editing.trim()}
              onClick={() => decide('edited', editing)}
            >
              {translate('auto.outgoingApproval.sendEdited', 'Send edited')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              {translate('auto.outgoingApproval.cancelEdit', 'Cancel')}
            </Button>
          </>
        )}
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {/* Custom build (outgoing-footer): the line Approve adds, which the owner can leave off. */}
      {footer ? (
        <label className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Checkbox
            checked={withFooter}
            disabled={busy}
            onCheckedChange={(next) => setWithFooter(next === true)}
            className="mt-px"
            aria-label={translate('auto.outgoingApproval.footer', 'Add the footer')}
          />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">{footer}</span>
        </label>
      ) : null}
      {/* Why off, not hidden, in a picked thread (HX T11): main keeps no rule for it, and a vanished
          row would move Approve under the pointer. */}
      <OutgoingApprovalAlways
        always={options.always}
        checked={always && threadTs === null}
        busy={busy || threadTs !== null}
        onChange={setAlways}
      />
      <OutgoingApprovalWork
        work={options.work}
        selected={workId}
        busy={busy}
        onSelect={setWorkId}
      />
      <OutgoingApprovalVenue
        options={options}
        threadTs={threadTs}
        busy={busy}
        onThread={setThreadTs}
        onMove={(moveTo) =>
          decide(editing === null ? 'approved' : 'edited', editing ?? undefined, { moveTo })
        }
      />
      {growsUp ? null : heldNote}
    </div>
  )
}

export function OutgoingApprovalCard({ item }: { item: PulseInboxItem }): React.JSX.Element {
  // Custom build (hq-spaces): the workspace the message goes out from, as a thin stripe.
  const spaces = useHqSpaces()
  const project = outgoingApprovalHeadProject(splitOutgoingApprovalBody(item.body).head)
  return (
    <li
      style={hqSpaceStripeStyle(spaces.stripeOf({ project }))}
      className="flex flex-col gap-1.5 rounded-md px-2 py-2 hover:bg-accent"
    >
      <OutgoingApprovalDecision item={item} />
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
