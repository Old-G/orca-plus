// Custom build (hq-plus-views): the decision on a held outgoing call — where it goes, its whole text, and
// Approve / Edit / Reject. What was picked, and the sending itself, stay with each side.
import type { JSX, ReactNode } from 'react'
import type {
  OutgoingApprovalChoice,
  OutgoingApprovalOptions
} from '../outgoing-approval/outgoing-approval-options'
import { HqPlusApproveAlways } from './HqPlusApproveAlways'
import { HqPlusApproveSource } from './HqPlusApproveSource'
import { HqPlusApproveVenue } from './HqPlusApproveVenue'
import { HqPlusApproveWork } from './HqPlusApproveWork'
import type { HqPlusApproveControls, HqPlusApproveWords } from './hq-plus-approve-controls'
import { hqPlusClasses } from './hq-plus-look'
import { useSteadyClick, type SteadyClick } from './use-steady-click'

export type HqPlusApprovePicked = {
  /** The text being edited; null when it is not. */
  editing: string | null
  threadTs: string | null
  /** Custom build (router v2 T1): the work the owner picked on the card; null keeps the card's own. */
  workId: string | null
  /** Custom build (HX T2c): «Always for this», kept only with a plain Approve. */
  always: boolean
}

export function HqPlusApproveDecision({
  place,
  title,
  head,
  text,
  unread,
  at,
  canEdit,
  only,
  wrongChannel,
  options,
  picked: { editing, threadTs, workId, always },
  busy,
  error,
  growsUp,
  words,
  icons,
  Button,
  Textarea,
  Checkbox,
  toChat,
  confirm,
  aim,
  onEdit,
  onThread,
  onWork,
  onAlways,
  onOpenLink,
  onDecide
}: {
  place: string | null
  /** Said when the place is not known. */
  title: string
  head: string
  text: string
  unread: boolean
  /** Null when nobody said when it was held. */
  at: number | null
  canEdit: boolean
  /** The one answer there is, in place of Approve / Edit / Reject; the Mac's card has none. */
  only?: { label: string; outcome: 'approved' | 'rejected' }
  /** Custom build (hq-spaces): the message is about to leave through another workspace's messenger. */
  wrongChannel: { space: string; channel: string } | null
  options: OutgoingApprovalOptions
  picked: HqPlusApprovePicked
  busy: boolean
  error: string | null
  /** Custom build (hq-approve-steady): the box is pinned at its bottom (a toast), so a line added
   *  below the buttons lifts them. */
  growsUp: boolean
  words: HqPlusApproveWords
  /** The side's own way to the asking chat; it decides nothing. */
  toChat: ReactNode
  /** The phone's second press, right under the row it asks about. */
  confirm?: ReactNode
  /** The side's own guard against a button that moved; without it, the mouse's. */
  aim?: SteadyClick
  onEdit: (text: string | null) => void
  onThread: (ts: string | null) => void
  onWork: (id: string | null) => void
  onAlways: (next: boolean) => void
  onOpenLink: (url: string) => void
  onDecide: (
    outcome: 'approved' | 'edited' | 'rejected',
    editedText?: string,
    extra?: OutgoingApprovalChoice
  ) => void
} & HqPlusApproveControls): JSX.Element {
  const pointer = useSteadyClick()
  const steady = aim ?? pointer
  // Why above the buttons in a toast and last elsewhere: a note that appears must not move them.
  const heldNote = steady.held ? (
    <p role="status" className="text-xs text-muted-foreground">
      {words.movedUnderPointer}
    </p>
  ) : null

  return (
    // Custom build (hq-approve-steady): a button takes a click only where the pointer saw it.
    <div ref={steady.ref} className="contents" onClickCapture={steady.onClickCapture}>
      <div className="flex items-start gap-2">
        <icons.warning className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {/* Custom build (approve-slack-place): a Slack message's card opens with where it lands —
              `DM: Name`, `Thread in #channel: Name` — named from the call's own ids. */}
          {place ? (
            <p
              data-approval-place="true"
              className={hqPlusClasses(
                'text-sm break-words text-foreground',
                unread ? 'font-semibold' : 'font-medium'
              )}
            >
              {place}
            </p>
          ) : (
            <p className={hqPlusClasses('truncate text-sm', unread && 'font-semibold')}>{title}</p>
          )}
          {/* Custom build (outgoing-approval-target): where it goes and from which chat, wrapped. */}
          <p className="text-xs break-words text-muted-foreground" title={head}>
            {head}
          </p>
        </div>
        {at === null ? null : (
          <span className="shrink-0 text-[11px] text-muted-foreground">{words.ago(at)}</span>
        )}
      </div>
      {wrongChannel ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/50 bg-destructive/10 px-2 py-1 text-xs text-destructive"
        >
          {words.wrongChannel(wrongChannel)}
        </p>
      ) : null}
      {/* Custom build (hq-approve-source): the message this answers, above the draft. */}
      <HqPlusApproveSource
        source={options.source}
        words={words}
        icons={icons}
        onOpenLink={onOpenLink}
      />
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
          aria-label={words.editLabel}
          onChange={(event) => onEdit(event.target.value)}
        />
      )}
      {/* Custom build (hq-approve-steady): the buttons sit right under the text; what loads later
          (another venue) appears below them, so Approve never moves under the pointer. The
          mark lets HQ+ style this row alone — its rule on any .justify-end also painted «Ask in … instead»
          as Approve, right under it. */}
      {growsUp ? heldNote : null}
      <div className="flex flex-wrap justify-end gap-1" data-approval-decide="true">
        {only ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() => onDecide(only.outcome)}
            >
              {only.label}
            </Button>
            {toChat}
          </>
        ) : editing === null ? (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                onDecide('approved', undefined, always && threadTs === null ? { always: true } : {})
              }
            >
              {words.approve}
            </Button>
            {canEdit ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => onEdit(text)}
              >
                {words.edit}
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onDecide('rejected')}
            >
              {words.reject}
            </Button>
            {toChat}
          </>
        ) : (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy || !editing.trim()}
              onClick={() => onDecide('edited', editing)}
            >
              {words.sendEdited}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => onEdit(null)}
            >
              {words.cancelEdit}
            </Button>
          </>
        )}
      </div>
      {confirm}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {/* Why off, not hidden, in a picked thread (HX T11): main keeps no rule for it, and a vanished
          row would move Approve under the pointer. */}
      <HqPlusApproveAlways
        always={options.always}
        checked={always && threadTs === null}
        busy={busy || threadTs !== null}
        words={words}
        Checkbox={Checkbox}
        onChange={onAlways}
      />
      <HqPlusApproveWork
        work={options.work}
        selected={workId}
        busy={busy}
        words={words}
        icons={icons}
        Button={Button}
        onSelect={onWork}
      />
      <HqPlusApproveVenue
        options={options}
        threadTs={threadTs}
        busy={busy}
        words={words}
        icons={icons}
        Button={Button}
        onThread={onThread}
        onMove={(moveTo) =>
          onDecide(editing === null ? 'approved' : 'edited', editing ?? undefined, { moveTo })
        }
      />
      {growsUp ? null : heldNote}
    </div>
  )
}
